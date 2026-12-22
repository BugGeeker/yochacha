import {
  ApiError,
  listCreators,
  listStudios,
  type Studio,
  getGallery,
  searchFavorites,
  type Creator,
  type Card,
} from "@yochacha/api-client";
import { computed, ref, shallowRef, watch, onBeforeUnmount } from "vue";
import { message } from "../../shared/format";
import { useReadingPosition } from "../../composables/useReadingPosition";
import { useGalleryRoute, type Mode } from "./useGalleryRoute";
import { useFilters } from "./useFilters";
import { useShared } from "./useShared";
import { collectionWindow, type Direction } from "./collectionWindow";
import { loadThrough } from "./pagination";
export function useGallery(
  user: string,
  presentation: (id?: string | null) => string | null | undefined,
  preload: (cards: Card[], anchor?: string) => void,
) {
  const {
    route,
    router,
    mode,
    cid,
    pid,
    directory,
    studioKey,
    byStudio,
    reading,
    page,
    close,
    switchView,
  } = useGalleryRoute(user);
  const error = ref("");
  const {
    query,
    category,
    format,
    issue,
    selected,
    include,
    chooseStudio,
    cancelSearch,
    readSearch,
  } = useFilters(error);
  const { hasShared, sharedPage, sharedAccess, checkShared } = useShared(mode);
  const studios = ref<Studio[]>([]);
  // Reuse directory counts when only the gallery search changes.
  let studioPage: string | undefined;
  const directoryContext = () =>
    [route.path, studioKey.value, byStudio.value].join("/");
  const studio = computed(() =>
    studios.value.find((s) => s.id === studioKey.value),
  );
  const creators = ref<Creator[]>([]);
  const creator = computed(() =>
    creators.value.find((p) => p.id === pid.value),
  );
  const matches = computed(() =>
    (byStudio.value ? studios.value : creators.value).filter((p) =>
      p.name.toLowerCase().includes(query.value.trim().toLowerCase()),
    ),
  );
  const album = ref<Card>(),
    displayed = shallowRef<Card[]>([]),
    tags = ref<string[]>([]),
    cursor = ref<string | null>(null);
  const scopeCount = ref<number | null>();
  const loading = ref(false);
  const resultCount = computed(() => {
    if (error.value || (loading.value && !displayed.value.length)) return;
    if (!cursor.value) return displayed.value.length;
    if (query.value.trim() || selected.value.length || issue.value) return;
    return studioKey.value ? scopeCount.value : creator.value?.count;
  });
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
  let pendingRefresh = false;
  async function favoritePage(cursor: string) {
    const offset = Number(cursor);
    const { items, more } = await searchFavorites({
      body: {
        folder: String(route.params.folderId || "") || undefined,
        query: query.value,
        kind: String(route.query.kind || "") || undefined,
        source: String(route.query.source || "") || undefined,
        order: String(route.query.order || "") || undefined,
        offset,
      },
    });
    return {
      items,
      tags: [],
      scopeCount: null,
      nextCursor: more ? String(offset + items.length) : null,
    };
  }
  const windowed = collectionWindow();
  const start = ref(0),
    previous = ref<string | null>(null);
  function preserveReadingPosition() {
    if (!reading.value || position.moving.value || !displayed.value.length)
      return;
    const ticket = seq;
    const saved = position.snapshot(start.value > 0);
    void position.restore(saved, () => ticket === seq);
  }
  function clearAlbum() {
    windowed.clear();
    previous.value = null;
    start.value = 0;
    album.value = undefined;
    displayed.value = [];
    scopeCount.value = undefined;
    cursor.value = null;
  }
  async function load(
    action: Direction | "open" | "first" | "refresh" = "open",
  ) {
    const keep = action === "refresh";
    const first = action === "first";
    const append = action === "previous" || action === "next";
    if ((append || keep) && loading.value) {
      // Replay changes that arrive while a page is still loading.
      if (
        keep &&
        (pid.value ||
          studio.value ||
          mode.value === "favorites" ||
          mode.value === "shared")
      )
        pendingRefresh = true;
      return;
    }
    pendingRefresh = false;
    if (
      append &&
      (error.value || !(action === "previous" ? previous.value : cursor.value))
    )
      return;
    const ticket = ++seq;
    const reset = !keep && !append;
    const prev = reset ? position.begin() : undefined;
    if (reset) {
      cancelSearch();
      clearAlbum();
      tags.value = [];
      if (directoryContext() !== studioPage) {
        creators.value = [];
        studioPage = undefined;
      }
      if (mode.value === "shared" || cid.value || mode.value === "assets")
        studios.value = [];
    }
    if (!keep || cid.value) loading.value = true;
    error.value = "";
    try {
      if (reset) await readSearch(() => ticket === seq);
      if (ticket !== seq) return;
      if (cid.value) {
        let direction: Direction | undefined = append ? action : undefined;
        const shared = mode.value === "shared";
        let grant = album.value?.grant ?? null;
        if (shared && !append) grant = await sharedAccess(cid.value);
        if (ticket !== seq) return;
        if (shared && !grant) throw Error("此共享已不可用");
        const media =
          typeof route.query.media === "string" ? route.query.media : undefined;
        let saved = keep ? position.snapshot(start.value > 0) : prev;
        let target = first ? undefined : (media ?? saved?.anchor);
        let result;
        try {
          result = await windowed.read(cid.value, grant, direction, target);
        } catch (e) {
          if (
            ticket !== seq ||
            !direction ||
            !(e instanceof ApiError) ||
            e.status !== 409
          )
            throw e;
          // Membership or sort changed. Never mix pages from different revisions.
          direction = undefined;
          saved = position.snapshot(true);
          target = media ?? saved.anchor;
          result = await windowed.read(cid.value, grant, undefined, target);
        }
        if (ticket !== seq) return;
        // The shared refresh timer or a 409 recovery can finish several
        // screens behind a reader. Re-seek once around the live position.
        if (!direction && (keep || append) && !media && !route.query.media) {
          const current = position.snapshot(start.value > 0);
          if (
            current.anchor &&
            current.anchor !== target &&
            !result.items.some((c) => c.id === current.anchor)
          ) {
            target = current.anchor;
            result = await windowed.read(cid.value, grant, undefined, target);
            if (ticket !== seq) return;
          }
          saved = position.snapshot(start.value > 0);
          if (
            saved.anchor &&
            saved.anchor !== target &&
            !result.items.some((c) => c.id === saved?.anchor)
          )
            return;
        }
        const shifted = result.start !== start.value;
        if (direction && shifted) saved = position.snapshot(true);
        // A slow prefetch can finish after a change of direction or a swipe.
        // Do not evict the item the user is currently looking at.
        if (direction) {
          const current =
            viewing.value != null
              ? displayed.value[viewing.value]?.id
              : (saved?.anchor ?? position.snapshot(true).anchor);
          if (current && !result.items.some((c) => c.id === current)) return;
        }
        result.apply();
        if (result.album) album.value = result.album;
        start.value = result.start;
        displayed.value = result.items;
        previous.value = result.previous;
        cursor.value = result.next;
        if (!direction || shifted) {
          if (
            saved?.anchor &&
            !result.items.some((c) => c.id === saved?.anchor)
          )
            saved = undefined;
          if (!saved && target && result.items.some((c) => c.id === target))
            saved = {
              page: page.value,
              y: 0,
              count: 0,
              anchor: target,
              offset: 0.5,
            };
          if (first || (!saved && !direction)) window.scrollTo(0, 0);
          await position.restore(saved, () => ticket === seq);
          // The mounted reader now knows the available width, including the
          // sidebar and gutters, before the first intersection callbacks.
          if (ticket === seq && !direction && !grant && (!saved?.y || target))
            preload(result.items, target);
        }
      } else {
        const studioId =
          studioKey.value && studioKey.value !== "none"
            ? studioKey.value
            : undefined;
        if (
          !append &&
          (mode.value === "collections" || mode.value === "creators")
        ) {
          const context = directoryContext();
          const updateDirectory = keep || context !== studioPage;
          const [labels, people] = await Promise.all([
            updateDirectory ? listStudios() : undefined,
            updateDirectory && mode.value === "creators" && !byStudio.value
              ? listCreators({
                  query: directory.value ? { studioId } : undefined,
                })
              : undefined,
          ]);
          if (ticket !== seq) return;
          if (labels) studios.value = labels.items;
          studioPage = context;
          if (updateDirectory) creators.value = people?.items ?? [];
          if (studioId && !studio.value) throw Error("内容不可用");
          if (pid.value && !creator.value) throw Error("创作者目录不可用");
        }
        if (!directory.value) {
          const params = {
            view: mode.value,
            category: category.value || undefined,
            format: format.value || undefined,
            creatorId: pid.value,
            studioId,
            unassignedStudio: studioKey.value === "none" || undefined,
            issue: issue.value ? Number(issue.value) : undefined,
            query: query.value,
            tagIds: selected.value.join(","),
            includeCollectionTags: include.value,
          };
          const request = (cursor: string) =>
            mode.value === "shared"
              ? sharedPage()
              : mode.value === "favorites"
                ? favoritePage(cursor)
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
          if (
            mode.value === "favorites" &&
            keep &&
            route.query.media &&
            viewing.value == null
          )
            close();
          if (!append) scopeCount.value = data.scopeCount;
          cursor.value = data.nextCursor;
          tags.value = data.tags;
        }
      }
      if (reset && !cid.value)
        await position.restore(prev, () => ticket === seq);
    } catch (e) {
      if (ticket === seq) {
        error.value = message(e);
        // Preserve the reading position across a transient network error.
        if (
          (append || keep) &&
          cid.value &&
          e instanceof TypeError &&
          mode.value !== "shared"
        )
          return;
        cursor.value = null;
        if (
          mode.value === "shared" ||
          mode.value === "favorites" ||
          cid.value
        ) {
          clearAlbum();
        }
      }
    } finally {
      if (ticket === seq) {
        loading.value = false;
        if (pendingRefresh) refresh();
      }
    }
  }
  function top() {
    if (cid.value && start.value) {
      position.top();
      void load("first");
    } else position.top();
  }
  function refresh() {
    void load("refresh");
  }
  function navigate(next: Mode) {
    const path = {
      collections: "/",
      assets: "/media",
      creators: "/creators",
      shared: "/shared",
      favorites: "/favorites",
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
      /^\/(?:creators(?:\/[a-f0-9-]+)?|shared|favorites(?:\/[a-f0-9-]+)?)?(?:\?|$)/.test(
        previous,
      )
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
            ? studio.value
              ? "/creators?studio=" + studio.value.id
              : "/creators"
            : studio.value
              ? "/creators?by=studio"
              : byStudio.value
                ? "/creators"
                : "/",
    );
  }
  function select(i: number) {
    const c = displayed.value[i];
    if (!c) return;
    if (c.kind === "collection")
      void router.push({
        path: (c.grant ? "/shared/" : "/collections/") + c.id,
        query: {
          view: ["comic", "periodical", "book"].includes(
            presentation(c.category) ?? "",
          )
            ? "grid"
            : undefined,
        },
      });
    else
      void router.push({
        query: { ...route.query, pdfPage: undefined, media: c.id },
        state: { overlay: true, reading: history.state?.reading ?? null },
      });
  }
  function go(index: number) {
    const delta = Math.sign(index - (viewing.value ?? index));
    if (!delta) return;
    while (displayed.value[index]?.kind === "collection") index += delta;
    const c = displayed.value[index];
    if (c)
      void router.replace({
        query: { ...route.query, pdfPage: undefined, media: c.id },
      });
  }
  // 通过链接直接进入分页末尾时，也要提前准备下一页。
  watch([viewing, loading], ([index, pending]) => {
    if (pending || index == null) return;
    if (previous.value && index < 3) void load("previous");
    else if (cursor.value && index >= displayed.value.length - 3)
      void load("next");
  });
  watch(
    () => route.query.media,
    (id, prior) => {
      if (
        cid.value &&
        !loading.value &&
        typeof id === "string" &&
        viewing.value == null
      )
        refresh();
      // Back restores the reader's own history entry. Wait for the dialog to
      // release focus and the scroll lock before measuring the original row.
      const saved = history.state?.reading;
      if (!prior || id || saved?.page !== page.value || !saved.anchor) return;
      if (cid.value && !displayed.value.some((c) => c.id === saved.anchor)) {
        // The viewer may have advanced far enough to evict the originating page.
        void load();
      } else if (reading.value) {
        void position.restore(
          saved,
          () => !route.query.media && saved.page === page.value,
        );
      }
    },
  );
  watch(page, () => void load(), { immediate: true });
  watch(mode, checkShared, { immediate: true });
  window.addEventListener("focus", checkShared);
  const timer = setInterval(() => {
    if (mode.value === "shared" && !document.hidden) refresh();
  }, 3500);
  onBeforeUnmount(() => {
    window.removeEventListener("focus", checkShared);
    seq++;
    windowed.clear();
    cancelSearch();
    clearInterval(timer);
  });
  return {
    mode,
    hasShared,
    checkShared,
    top,
    start,
    previous,
    restoring: position.restoring,
    moving: position.moving,
    creator,
    resultCount,
    matches,
    directory,
    studioKey,
    byStudio,
    visitCreator,
    studios,
    studio,
    chooseStudio,
    issue,
    query,
    category,
    format,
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
    preserveReadingPosition,
    switchView,
    cid,
    pid,
  };
}
