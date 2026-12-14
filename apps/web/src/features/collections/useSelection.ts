import { ref, computed, type Ref } from "vue";
import type { Card } from "@yochacha/api-client";
export function useSelection(items: Ref<Card[]>) {
  const selected = ref(new Set<string>());
  const all = computed(
    () => !!items.value.length && selected.value.size === items.value.length,
  );
  const dragging = ref<string>();
  let anchor: string | undefined;

  function clear() {
    selected.value.clear();
    anchor = undefined;
  }
  function toggleAll() {
    if (all.value) clear();
    else selected.value = new Set(items.value.map((c) => c.id));
  }
  function toggle(index: number, range = false) {
    const c = items.value[index];
    if (!c) return;
    const start = range
      ? items.value.findIndex((item) => item.id === anchor)
      : -1;
    if (start >= 0) {
      for (const item of items.value.slice(
        Math.min(start, index),
        Math.max(start, index) + 1,
      ))
        selected.value.add(item.id);
    } else {
      if (selected.value.has(c.id)) selected.value.delete(c.id);
      else selected.value.add(c.id);
      anchor = c.id;
    }
  }
  return { selected, all, dragging, clear, toggleAll, toggle };
}
