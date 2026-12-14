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
      // A cold NAS may still be processing the first import after 8s.
      let missed = false;
      function check() {
        missed = document.hidden;
        if (!missed) refresh();
      }
      function resume() {
        if (missed && !document.hidden) check();
      }
      document.addEventListener("visibilitychange", resume);
      const timers = [900, 3000, 8000, 18000, 38000].map((delay) =>
        window.setTimeout(check, delay),
      );
      cleanup(() => {
        document.removeEventListener("visibilitychange", resume);
        timers.forEach((t) => clearTimeout(t));
      });
    },
    { immediate: true },
  );
}
