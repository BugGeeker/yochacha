import { watch, type Ref } from "vue";
import type { Card } from "@yochacha/api-client";

// A job can finish between the list response and the event subscription.
// Refresh once per page, never once per missing thumbnail.
export function usePendingCovers(cards: Ref<Card[]>, refresh: () => void) {
  watch(
    () =>
      cards.value.some(
        (c) => !c.thumbnail && (c.kind !== "collection" || !!c.cover),
      ),
    (pending, _, cleanup) => {
      if (!pending) return;
      const timers = [900, 3000, 8000].map((delay) =>
        window.setTimeout(() => {
          if (!document.hidden) refresh();
        }, delay),
      );
      cleanup(() => timers.forEach((t) => clearTimeout(t)));
    },
    { immediate: true },
  );
}
