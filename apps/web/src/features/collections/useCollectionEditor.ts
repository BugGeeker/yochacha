import { listCreators, listStudios, type Studio } from "@yochacha/api-client";
import { getCollection, deleteCollection } from "@yochacha/api-client";
import { computed, reactive, ref, shallowRef, watch } from "vue";
import { useAction } from "../../shared/useAction";
import { type Collection, type Card, type Creator } from "@yochacha/api-client";
import { fields, conflicts, validate } from "./draft";
import { useSelection } from "./useSelection";
import { persist } from "./persist";
import { moveGroup, stepGroup } from "./selectionOrder";

export function useCollectionEditor(id: string) {
  const { busy, error, run } = useAction();
  const detail = shallowRef<Collection>();
  const draft = reactive<ReturnType<typeof fields>>({
    title: "",
    category: "",
    creators: [],
    studio: "",
    issue: "",
    tags: [],
    pendingTag: "",
    cover: null,
    mode: "global",
  });
  const studios = shallowRef<Studio[]>([]);
  const creators = shallowRef<Creator[]>([]);
  const items = shallowRef<Card[]>([]);
  const { selected, all, dragging, clear, toggleAll, toggle } =
    useSelection(items);
  const stale = ref(false);
  const removed = computed(
    () => (detail.value?.items.length ?? 0) - items.value.length,
  );
  const orderMode = computed({
    get: () => draft.mode,
    set: (mode: Collection["orderMode"]) => {
      draft.mode = mode;
      if (!detail.value || mode === "manual") return;
      const kept = new Set(items.value.map((c) => c.id));
      items.value = detail.value.items.filter((c) => kept.has(c.id));
    },
  });
  const changedOrder = computed(() => {
    const d = detail.value;
    if (!d) return false;
    if (draft.mode !== d.orderMode) return true;
    if (draft.mode !== "manual") return false;
    const kept = new Set(items.value.map((i) => i.id));
    const before = d.items.filter((i) => kept.has(i.id));
    return before.some((c, i) => items.value[i]?.id !== c.id);
  });
  const changedInfo = computed(() => {
    const d = detail.value;
    if (!d) return false;
    const initial = fields(d);
    return (
      draft.title !== initial.title ||
      draft.category !== initial.category ||
      JSON.stringify(draft.creators) !== JSON.stringify(initial.creators) ||
      draft.studio !== initial.studio ||
      draft.issue !== initial.issue ||
      draft.cover !== initial.cover
    );
  });
  const changedTags = computed(
    () =>
      !!draft.pendingTag.trim() ||
      draft.tags.join("，") !== detail.value?.tags.join("，"),
  );
  const dirty = computed(
    () =>
      !!detail.value &&
      (!!removed.value ||
        changedOrder.value ||
        changedInfo.value ||
        changedTags.value),
  );
  const currentCover = computed(
    () =>
      items.value.find(
        (c) => c.id === (draft.cover ?? detail.value?.effectiveCover),
      ) ??
      items.value.find((c) => c.thumbnail) ??
      items.value[0],
  );
  let ticket = 0;
  function reset(next: Collection) {
    detail.value = next;
    Object.assign(draft, fields(next));
    items.value = next.items;
    stale.value = false;
    clear();
  }
  function load() {
    return run(async () => {
      ticket++;
      const [next, list, labels] = await Promise.all([
        getCollection({ id }),
        listCreators({}),
        listStudios(),
      ]);
      creators.value = list.items;
      studios.value = labels.items;
      reset(next);
    });
  }
  let pendingPreview = false;
  watch(dragging, (active) => {
    if (!active && pendingPreview) void refresh();
  });
  // 任务通知只更新版本相同的预览，不能覆盖用户的排列、移出和资料草稿。
  async function refresh() {
    if (!detail.value || busy.value || stale.value) return;
    pendingPreview = !!dragging.value;
    if (pendingPreview) return;
    const serial = ++ticket;
    try {
      const next = await getCollection({ id });
      if (ticket !== serial || busy.value) return;
      if (dragging.value) {
        pendingPreview = true;
        return;
      }
      if (conflicts(next, detail.value)) {
        if (dirty.value || selected.value.size) {
          stale.value = true;
          return;
        }
        reset(next);
        return;
      }
      const updated = new Map(next.items.map((item) => [item.id, item]));
      items.value = items.value.map((item) => updated.get(item.id) ?? item);
      detail.value = next;
    } catch {
      if (serial === ticket) error.value = "刷新预览失败，请重新加载";
    }
  }
  function applyMove(next: Card[]) {
    if (next.some((c, i) => items.value[i]?.id !== c.id)) {
      draft.mode = "manual";
      items.value = next;
    }
  }
  function drop(next: Card[]) {
    const from = items.value.findIndex((c) => c.id === dragging.value);
    const to = next.findIndex((c) => c.id === dragging.value);
    applyMove(moveGroup(items.value, selected.value, from, to));
  }
  function step(delta: -1 | 1) {
    applyMove(stepGroup(items.value, selected.value, delta));
  }
  function remove() {
    if (draft.cover && selected.value.has(draft.cover)) draft.cover = null;
    items.value = items.value.filter((c) => !selected.value.has(c.id));
    clear();
  }
  const partial = ref(false);
  watch(
    error,
    (v) => {
      if (!v) partial.value = false;
    },
    { flush: "sync" },
  );
  async function save() {
    const initialRevision = detail.value?.revision;
    let saved = false;
    await run(async () => {
      const d = detail.value;
      if (!d || stale.value) return;
      const tags = validate(draft);
      ticket++;
      if (conflicts(await getCollection({ id }), d)) {
        stale.value = true;
        return;
      }
      const ids = items.value.map((c) => c.id);
      reset(
        await persist(
          detail,
          draft,
          tags,
          ids,
          {
            removed: !!removed.value,
            order: changedOrder.value,
            info: changedInfo.value,
            tags: changedTags.value,
          },
          studios.value,
          creators.value,
        ),
      );
      saved = true;
    });
    if (!saved && error.value && detail.value?.revision !== initialRevision)
      partial.value = true;
    return saved;
  }
  async function dissolve() {
    let done = false;
    await run(async () => {
      if (!detail.value) return;
      await deleteCollection({
        id,
        query: { deleteExclusiveAtRevision: detail.value.revision },
      });
      detail.value = undefined;
      done = true;
    });
    return done;
  }
  return {
    detail,
    items,
    draft,
    creators,
    studios,
    currentCover,
    orderMode,
    selected,
    all,
    dirty,
    removed,
    busy,
    error,
    partial,
    stale,
    dragging,
    load,
    refresh,
    clear,
    toggleAll,
    toggle,
    drop,
    step,
    reset,
    save,
    remove,
    dissolve,
  };
}
