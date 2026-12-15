import { computed, onScopeDispose, reactive, watch } from "vue";
import type { Card } from "@yochacha/api-client";
import { listImageId } from "./listImages";

// Decode budgets apply only to offscreen images. Never evict visible items.
export function useRetainedImages(
  cards: () => Card[],
  nearby: () => Set<string>,
  grid: boolean,
) {
  const memory = (navigator as Navigator & { deviceMemory?: number })
    .deviceMemory;
  const tier = memory && memory <= 4 ? 0 : memory && memory >= 8 ? 2 : 1;
  const budget = (grid ? [32, 64, 96] : [48, 80, 128])[tier]! * 1024 ** 2;
  const byId = computed(() => new Map(cards().map((card) => [card.id, card])));
  const loaded = new Map<
    string,
    { bytes: number; version: ReturnType<typeof listImageId> }
  >();
  const pending = new Map<string, ReturnType<typeof setTimeout>>();
  const idle = reactive(new Set<string>());

  function cancel(id: string) {
    clearTimeout(pending.get(id));
    pending.delete(id);
  }
  function forget(id: string) {
    cancel(id);
    idle.delete(id);
    loaded.delete(id);
  }
  function trim() {
    // A mobile jump can move a whole preload window offscreen at once.
    // Use spare grid slots for a quick return without growing dense desktops.
    const limit = grid
      ? Math.max(0, Math.min(24, 48 - nearby().size - pending.size))
      : 24;
    let remaining = budget;
    let count = 0;
    for (const id of [...idle].reverse()) {
      const entry = loaded.get(id);
      if (!entry) continue;
      if (entry.bytes > remaining || count >= limit) forget(id);
      else {
        remaining -= entry.bytes;
        count++;
      }
    }
  }
  function remember(card: Card, event: Event) {
    const img = event.target;
    if (
      card.grant ||
      (!grid && card.kind === "video") ||
      !(img instanceof HTMLImageElement) ||
      !img.naturalWidth
    )
      return;
    if (!nearby().has(card.id) && !pending.has(card.id)) return;
    loaded.set(card.id, {
      bytes: img.naturalWidth * img.naturalHeight * 4,
      version: listImageId(card, grid),
    });
    if (pending.has(card.id)) {
      cancel(card.id);
      trim();
    }
  }
  watch(
    () => new Set(nearby()),
    (current, previous) => {
      for (const id of current) {
        cancel(id);
        idle.delete(id);
      }
      for (const id of previous) {
        if (current.has(id)) continue;
        const card = byId.value.get(id);
        if (!card || card.grant || (!grid && card.kind === "video")) continue;
        if (!loaded.has(id)) {
          // A quick reversal should reuse in-flight work. Bound both its age and concurrency.
          if (!listImageId(card, grid)) continue;
          if (pending.size >= (grid ? 8 : 2))
            forget(pending.keys().next().value!);
          pending.set(
            id,
            setTimeout(() => forget(id), 1200),
          );
        }
        idle.add(id);
      }
      trim();
    },
  );
  watch(byId, (current, previous) => {
    for (const id of pending.keys()) {
      const card = current.get(id);
      const old = previous.get(id);
      if (
        !card ||
        !old ||
        card.grant ||
        listImageId(old, grid) !== listImageId(card, grid)
      )
        forget(id);
    }
    for (const [id, entry] of loaded) {
      const card = current.get(id);
      if (!card || card.grant || entry.version !== listImageId(card, grid))
        forget(id);
    }
  });
  onScopeDispose(() => {
    for (const timer of pending.values()) clearTimeout(timer);
  });
  return { idle, remember };
}
