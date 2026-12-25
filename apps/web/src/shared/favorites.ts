import {
  computed,
  inject,
  onScopeDispose,
  provide,
  reactive,
  ref,
  shallowRef,
  watch,
  type InjectionKey,
} from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  changeFavorites,
  favoriteStatus,
  listFavoriteFolders,
  type Card,
  type FavoriteFolder,
} from "@yochacha/api-client";
import { message } from "./format";

type Prompt =
  | { mode: "choose"; card: Card }
  | { mode: "create" }
  | { mode: "rename" | "delete"; folder: FavoriteFolder }
  | { mode: "move"; source: string; ids: string[] };

const key: InjectionKey<ReturnType<typeof provideFavorites>> =
  Symbol("favorites");
export const useFavorites = () => inject(key)!;

export function provideFavorites(user: string, refresh?: () => void) {
  const route = useRoute(),
    router = useRouter();
  const active = computed(() => route.name === "favorites");
  const folder = computed(() => String(route.params.folderId || ""));
  const folders = shallowRef<FavoriteFolder[]>([]);
  const current = computed(() =>
    folders.value.find((d) => d.id === folder.value),
  );
  const prompt = shallowRef<Prompt>();
  const picked = ref<Set<string>>();
  const notice = ref<{ text: string; tone: "success" | "warning" | "error" }>();
  let timeout: number | undefined;
  function notify(
    text: string,
    tone: "success" | "warning" | "error" = "success",
  ) {
    notice.value = { text, tone };
    clearTimeout(timeout);
    timeout = window.setTimeout(
      () => (notice.value = undefined),
      tone === "success" ? 3000 : 6500,
    );
  }
  const members = reactive(new Map<string, string[]>());
  const saving = reactive(new Set<string>());
  // Track visible shortcuts and open menus, not every card in the gallery.
  const mounted = new Map<string, number>();
  let timer: number | undefined,
    epoch = 0;
  function schedule() {
    clearTimeout(timer);
    timer = window.setTimeout(() => void statuses(), 20);
  }
  function observe(id: string) {
    mounted.set(id, (mounted.get(id) ?? 0) + 1);
    if (!members.has(id)) schedule();
    return () => {
      const n = mounted.get(id)! - 1;
      if (n) mounted.set(id, n);
      else {
        mounted.delete(id);
        members.delete(id);
      }
    };
  }
  async function statuses(force = false) {
    const ids = [...mounted.keys()].filter((id) => force || !members.has(id));
    if (!ids.length) return;
    const ticket = ++epoch;
    try {
      for (let i = 0; i < ids.length; i += 500) {
        const batch = ids.slice(i, i + 500);
        const rows = await favoriteStatus({ body: { ids: batch } });
        if (ticket !== epoch) return;
        const next = new Map<string, string[]>();
        for (const row of rows) {
          if (!next.has(row.id)) next.set(row.id, []);
          next.get(row.id)!.push(row.folder);
        }
        for (const id of batch)
          if (mounted.has(id) && !saving.has(id))
            members.set(id, next.get(id) ?? []);
      }
    } catch (e) {
      if (ticket === epoch) notify(message(e), "error");
    }
  }
  let generation = 0;
  async function loadFolders(reportError = false) {
    const ticket = ++generation;
    try {
      const list = await listFavoriteFolders();
      if (ticket !== generation) return;
      folders.value = list;
      if (active.value && folder.value && !current.value)
        void router.replace("/favorites");
    } catch (e) {
      if (reportError) throw e;
      if (ticket === generation) notify(message(e), "error");
    }
  }
  function changed() {
    void statuses(true);
    if (active.value || prompt.value) void loadFolders();
    if (active.value || route.name === "shared") refresh?.();
  }
  function foreground() {
    if (!document.hidden) changed();
  }
  window.addEventListener("favorites-changed", changed);
  document.addEventListener("visibilitychange", foreground);
  onScopeDispose(() => {
    generation++;
    epoch++;
    clearTimeout(timeout);
    clearTimeout(timer);
    window.removeEventListener("favorites-changed", changed);
    document.removeEventListener("visibilitychange", foreground);
  });
  watch(
    () => route.path,
    () => {
      prompt.value = undefined;
      if (active.value) void loadFolders();
      else {
        generation++;
        folders.value = [];
      }
    },
    { immediate: true },
  );
  watch(
    () => route.query.media,
    () => {
      // Browser Back can remove the preview hosting the folder picker.
      if (prompt.value?.mode === "choose") prompt.value = undefined;
    },
  );
  watch(
    () => route.fullPath,
    () => (picked.value = undefined),
  );
  async function change(card: Card, add: string[], remove: string[]) {
    const { id, kind, grant } = card;
    if (saving.has(id)) return;
    const old = members.get(id) ?? [];
    saving.add(id);
    members.set(id, [
      ...new Set([...old.filter((x) => !remove.includes(x)), ...add]),
    ]);
    try {
      await changeFavorites({ body: { id, kind, grant, add, remove } });
    } catch (e) {
      members.set(id, old);
      throw e;
    } finally {
      saving.delete(id);
      if (!mounted.has(id)) members.delete(id);
      changed();
    }
  }
  async function removeFromFolder(card: Card, source: string) {
    if (!source || saving.has(card.id)) return;
    try {
      await change(card, [], [source]);
      notify(source === user ? "已取消喜欢" : "已从收藏夹移除");
    } catch (e) {
      notify(message(e), "error");
    }
  }
  async function like(card: Card) {
    if (saving.has(card.id)) return;
    try {
      await change(card, [user], []);
      notify("已加入我喜欢的作品");
    } catch (e) {
      notify(message(e), "error");
    }
  }
  async function toggle(card: Card) {
    try {
      if (saving.has(card.id)) return;
      let list = members.get(card.id);
      if (!list) {
        saving.add(card.id);
        try {
          list = (await favoriteStatus({ body: { ids: [card.id] } })).map(
            (row) => row.folder,
          );
          if (!mounted.has(card.id)) return;
          members.set(card.id, list);
        } finally {
          saving.delete(card.id);
        }
      }
      if (list.includes(user)) return removeFromFolder(card, user);
      return like(card);
    } catch (e) {
      notify(message(e), "error");
    }
  }
  const state = {
    user,
    folders,
    current,
    folder,
    active,
    members,
    prompt,
    picked,
    saving,
    notice,
    notify,
    observe,
    like,
    toggle,
    removeFromFolder,
    change,
    loadFolders,
    changed,
  };
  provide(key, state);
  return state;
}
