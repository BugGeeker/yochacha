import {
  getCollection,
  listCreators,
  getGallery,
  type Creator,
  type Card,
} from "@yochacha/api-client";
import { computed, ref, shallowRef, watch, onBeforeUnmount } from "vue";
import { message } from "../../shared/format";
import { useReadingPosition } from "../../composables/useReadingPosition";
import { useGalleryRoute, type Mode } from "./useGalleryRoute";
import { useFilters } from "./useFilters";
import { useShared } from "./useShared";
import { loadThrough } from "./pagination";
export function useGallery(
  user: string,
  loadWall: () => Promise<unknown>,
  preload: (cards: Card[], anchor?: string) => void,
) {
  const {
    route,
    router,
    mode,
    cid,
    pid,
    directory,
    reading,
    page,
    close,
    switchView,
  } = useGalleryRoute(user);
  const error = ref("");
  const { query, selected, include, cancelSearch, readSearch } =
    useFilters(error);
  const { hasShared, sharedPage, sharedAccess, checkShared } = useShared(mode);
  const creators = ref<Creator[]>([]);
  const creator = computed(() =>
    creators.value.find((p) => p.id === pid.value),
  );
  const matches = computed(() =>
    creators.value.filter((p) =>
      p.name.toLowerCase().includes(query.value.trim().toLowerCase()),
    ),
  );
  const album = ref<Card>(),
    displayed = shallowRef<Card[]>([]),
    tags = ref<string[]>([]),
    cursor = ref<string | null>(null);
  const loading = ref(false);
  const viewing = computed(() => {
    if (!route.query.media) return;
    const i = displayed.value.findIndex(
      (c) => c.kind !== "collection" && c.id === route.query.media,
    );
    return i >= 0 ? i : undefined;
  });
  const position = useReadingPosition(
    () => page.value,
    () => displayed.value.length,
  );
  let seq = 0;
  async function detail() {
    let grant: string | null = null;
    if (mode.value === "shared") {
      grant = await sharedAccess(cid.value);
      if (!grant) throw Error("此共享已不可用");
    }
    const d = await getCollection({
      id: cid.value,
      query: { grant: grant ?? undefined },
    });
    const { items, ...summary } = d;
    const card: Card = {
      ...summary,
      kind: "collection",
      grant,
      count: d.items.length,
      width: null,
      height: null,
      thumbnail: null,
      duration: null,
    };
    return { card, items };
  }
  async function load(append = false, keep = false) {
    if ((append && (!cursor.value || loading.value)) || (keep && loading.value))
      return;
    const ticket = ++seq;
    const reset = !keep && !append;
    const prev = reset ? position.begin() : undefined;
    if (reset) {
      cancelSearch();
      album.value = undefined;
      displayed.value = [];
      cursor.value = null;
      tags.value = [];
      creators.value = [];
    }
    if (!keep) loading.value = true;
    error.value = "";
    try {
      if (reset) {
        // 刷新较深的瀑布流位置时，先确保异步组件可挂载。
        await Promise.all([
          readSearch(() => ticket === seq),
          prev?.y && !reading.value && !directory.value
            ? loadWall()
            : undefined,
        ]);
      }
      if (ticket !== seq) return;
      if (cid.value) {
        const result = await detail();
        if (ticket !== seq) return;
        if (reset && !result.card.grant && (!prev?.y || prev.anchor)) {
          preload(
            result.items,
            typeof route.query.media === "string"
              ? route.query.media
              : prev?.anchor,
          );
        }
        album.value = result.card;
        displayed.value = result.items;
      } else {
        if (mode.value === "creators" && !append) {
          const result = await listCreators();
          if (ticket !== seq) return;
          creators.value = result.items;
          if (pid.value && !creator.value) throw Error("创作者目录不可用");
        }
        if (!directory.value) {
          const params = {
            view: mode.value,
            creatorId: pid.value,
            query: query.value,
            tagIds: selected.value.join(","),
            includeCollectionTags: include.value,
          };
          const request = (cursor: string) =>
            mode.value === "shared"
              ? sharedPage()
              : getGallery({ query: { ...params, cursor } });
          const count = prev?.count ?? displayed.value.length;
          const target =
            reset &&
            typeof route.query.media === "string" &&
            /^[a-f0-9-]{36}$/.test(route.query.media)
              ? route.query.media
              : prev?.anchor;
          const data = await loadThrough(
            request,
            append ? (cursor.value ?? "") : "",
            append ? 0 : count,
            append ? undefined : target,
            () => ticket === seq,
          );
          if (ticket !== seq) return;
          displayed.value = append
            ? displayed.value.concat(data.items)
            : data.items;
          cursor.value = data.nextCursor;
          tags.value = data.tags;
        }
      }
      if (reset) await position.restore(prev, () => ticket === seq);
    } catch (e) {
      if (ticket === seq) {
        error.value = message(e);
        cursor.value = null;
        if (mode.value === "shared" || cid.value) {
          album.value = undefined;
          displayed.value = [];
        }
      }
    } finally {
      if (ticket === seq) loading.value = false;
    }
  }
  function refresh() {
    void load(false, true);
  }
  function navigate(next: Mode) {
    const path = {
      collections: "/",
      assets: "/media",
      creators: "/creators",
      shared: "/shared",
    }[next];
    if (route.fullPath === path) {
      position.top();
      refresh();
    } else void router.push(path);
  }
  function visitCreator(id: string) {
    void router.push("/creators/" + id);
  }
  function back() {
    const previous = history.state?.back as string | null;
    if (
      previous &&
      /^\/(?:creators(?:\/[a-f0-9-]+)?|shared)?(?:\?|$)/.test(previous)
    ) {
      router.back();
      return;
    }
    void router.replace(
      mode.value === "shared"
        ? "/shared"
        : album.value?.creatorId
          ? "/creators/" + album.value.creatorId
          : pid.value
            ? "/creators"
            : "/",
    );
  }
  function select(i: number) {
    const c = displayed.value[i];
    if (!c) return;
    if (c.kind === "collection")
      void router.push((c.grant ? "/shared/" : "/collections/") + c.id);
    else
      void router.push({
        query: { ...route.query, media: c.id },
        state: { overlay: true, reading: history.state?.reading ?? null },
      });
  }
  function go(index: number) {
    const delta = Math.sign(index - (viewing.value ?? index));
    if (!delta) return;
    while (displayed.value[index]?.kind === "collection") index += delta;
    const c = displayed.value[index];
    if (c) void router.replace({ query: { ...route.query, media: c.id } });
  }
  // 通过链接直接进入分页末尾时，也要提前准备下一页。
  watch([viewing, loading], ([index, pending]) => {
    if (
      index != null &&
      !pending &&
      cursor.value &&
      index >= displayed.value.length - 3
    )
      void load(true);
  });
  watch(page, () => void load(), { immediate: true });
  watch(mode, checkShared, { immediate: true });
  window.addEventListener("focus", checkShared);
  const timer = setInterval(() => {
    if (mode.value === "shared" && !document.hidden) refresh();
  }, 3500);
  onBeforeUnmount(() => {
    window.removeEventListener("focus", checkShared);
    seq++;
    cancelSearch();
    clearInterval(timer);
  });
  return {
    mode,
    hasShared,
    checkShared,
    top: position.top,
    moving: position.moving,
    creator,
    matches,
    directory,
    visitCreator,
    query,
    selected,
    include,
    album,
    tags,
    cursor,
    viewing,
    error,
    loading,
    displayed,
    load,
    back,
    select,
    go,
    refresh,
    navigate,
    close,
    reading,
    switchView,
    cid,
    pid,
  };
}
