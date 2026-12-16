import { onScopeDispose, watch } from "vue";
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
export function useThumbnailLoading(items: () => Card[]) {
  let native = fastThumbnails();
  // Refreshes replace Card objects even when the thumbnail hasn't changed.
  // Only remember native requests, and only within the current page window.
  const direct = new Set<string>();
  watch(items, (cards) => {
    if (!direct.size) return;
    const live = new Set(cards.map((c) => c.thumbnail));
    for (const id of direct) if (!live.has(id)) direct.delete(id);
  });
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
  return ({ thumbnail }: Card) => {
    if (!thumbnail || !directOrigin()) return false;
    if (native) direct.add(thumbnail);
    return direct.has(thumbnail);
  };
}

// Stable four-item boundaries let private HTTP cache revalidation survive
// reversals and page shifts. Neither shared items nor CDN tickets use this.
export function thumbnailGroup(
  items: Card[],
  index: number,
  direct: (card: Card) => boolean,
) {
  const start = index - (index % 4);
  const group = items.slice(start, start + 4);
  // A newly published thumbnail can share a row with native requests made
  // before the connection slowed. Never download those neighbours again.
  if (
    group.length < 2 ||
    group.some((c) => c.grant || !c.thumbnail || direct(c))
  )
    return;
  const ids = group.map((c) => c.thumbnail);
  if (new Set(ids).size !== ids.length) return;
  return { versions: ids.join(","), index: index - start };
}
