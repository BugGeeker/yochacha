import { reactive, watch } from "vue";
import type { Card } from "@yochacha/api-client";
import { listImageId, useReadingQuality } from "./useReadingQuality";

// Only completed images may stay mounted outside the preload window.
// Charge natural pixels, not compressed file size or CSS display size.
export function useRetainedImages(
  cards: () => Card[],
  nearby: () => Set<string>,
  grid: boolean,
) {
  const { quality } = useReadingQuality();
  const memory = (navigator as Navigator & { deviceMemory?: number })
    .deviceMemory;
  const budget =
    (memory && memory <= 4 ? 32 : memory && memory >= 8 ? 96 : 64) * 1024 ** 2;
  const loaded = new Map<
    string,
    { bytes: number; version: ReturnType<typeof listImageId> }
  >();
  const idle = reactive(new Set<string>());
  function remember(card: Card, event: Event) {
    const img = event.target;
    if (card.grant || !(img instanceof HTMLImageElement) || !img.naturalWidth)
      return;
    loaded.set(card.id, {
      bytes: img.naturalWidth * img.naturalHeight * 4,
      version: listImageId(card, grid),
    });
  }
  watch(
    () => new Set(nearby()),
    (current, previous) => {
      for (const id of current) idle.delete(id);
      for (const id of previous)
        if (!current.has(id) && loaded.has(id)) idle.add(id);
      let remaining = budget;
      // Visible and preloading cards always win, even on wide screens.
      let count = current.size;
      for (const id of [...idle].reverse()) {
        const bytes = loaded.get(id)!.bytes;
        if (bytes > remaining || count >= 48) {
          idle.delete(id);
          loaded.delete(id);
        } else {
          remaining -= bytes;
          count++;
        }
      }
    },
  );
  watch([quality, cards], ([, items]) => {
    const current = new Map(items.map((c) => [c.id, c]));
    for (const [id, entry] of loaded) {
      const card = current.get(id);
      if (!card || card.grant || entry.version !== listImageId(card, grid)) {
        idle.delete(id);
        loaded.delete(id);
      }
    }
  });
  return { idle, remember };
}
