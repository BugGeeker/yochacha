import { onScopeDispose } from "vue";
import type { Card } from "@yochacha/api-client";
import { directOrigin } from "../media/variants";

type Connection = {
  saveData?: boolean;
  effectiveType?: string;
  downlink?: number;
  rtt?: number;
};
export function fastThumbnails(
  connection = (navigator as Navigator & { connection?: Connection })
    .connection,
) {
  return (
    !connection?.saveData &&
    (!connection?.effectiveType || connection.effectiveType === "4g") &&
    (connection?.downlink ?? Infinity) > 1 &&
    (connection?.rtt ?? 0) < 150
  );
}

// Native lazy requests are cheap, but browsers can continue downloading
// detached tiles. On a slow link use the pool, which aborts obsolete work.
export function useThumbnailLoading() {
  let native = fastThumbnails();
  const choices = new WeakMap<Card, boolean>();
  if (native && typeof PerformanceObserver !== "undefined") {
    let slow = 0;
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as PerformanceResourceTiming[]) {
        if (entry.initiatorType !== "img" || !entry.name.includes("/variants/"))
          continue;
        slow = entry.duration >= 120 ? slow + 1 : 0;
        if (slow >= 3) {
          native = false;
          observer.disconnect();
          return;
        }
      }
    });
    observer.observe({ entryTypes: ["resource"] });
    onScopeDispose(() => observer.disconnect());
  }
  return (card: Card) => {
    // Keep mounted tiles on the same path so switching cannot fetch twice.
    if (!choices.has(card)) choices.set(card, native);
    return directOrigin() && choices.get(card);
  };
}

// Stable four-item boundaries let private HTTP cache revalidation survive
// reversals and page shifts. Neither shared items nor CDN tickets use this.
export function thumbnailGroup(items: Card[], index: number) {
  const start = index - (index % 4);
  const group = items.slice(start, start + 4);
  if (group.length < 2 || group.some((c) => c.grant || !c.thumbnail)) return;
  const ids = group.map((c) => c.thumbnail);
  if (new Set(ids).size !== ids.length) return;
  return { versions: ids.join(","), index: index - start };
}
