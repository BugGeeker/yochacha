import { ref, nextTick, onBeforeUnmount } from "vue";
import { useRoute, useRouter } from "vue-router";

interface Position {
  page: string;
  count: number;
  y: number;
  anchor?: string;
  offset?: number;
}

// 每个历史条目单独记录，避免同一路径下的筛选和阅读进度互相覆盖。
export function useReadingPosition(page: () => string, count: () => number) {
  const route = useRoute(),
    router = useRouter();
  let active = "",
    pending = 0;
  const moving = ref(true);
  let returning = false,
    settle = 0;
  function finish() {
    clearTimeout(settle);
    returning = false;
    moving.value = false;
  }
  function interrupt() {
    if (!returning) return;
    window.scrollTo({ top: window.scrollY, behavior: "instant" });
    finish();
    capture(true);
  }
  function top() {
    if (active !== page()) return;
    clearTimeout(pending);
    clearTimeout(settle);
    returning = true;
    moving.value = true;
    const reading = { page: active, y: 0, count: 0 };
    history.replaceState({ ...history.state, reading }, "");
    if (route.hash.startsWith("#at-"))
      void router.replace({ query: route.query, hash: "", state: { reading } });
    document.getElementById("content")?.focus({ preventScroll: true });
    window.scrollTo({
      top: 0,
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "instant"
        : "smooth",
    });
    settle = window.setTimeout(interrupt, 2500);
    if (window.scrollY <= 0) finish();
  }
  const inputs = ["wheel", "touchstart", "pointerdown", "keydown"];
  for (const event of inputs)
    window.addEventListener(event, interrupt, { passive: true });
  // Prefer a stable item and fractional offset over a document coordinate.
  // A collection may discard the entire page above this item on the next render.
  function snapshot(force = false, anchor?: string): Position {
    const pos: Position = { page: page(), y: window.scrollY, count: count() };
    if (!force && !pos.y && !anchor) return pos;
    const reader = document.querySelector(".reader");
    const mark = innerHeight / 2;
    const bounds = reader?.getBoundingClientRect();
    const x = bounds ? bounds.left + bounds.width / 2 : innerWidth / 2;
    // The tapped image can differ from the item at the screen centre.
    let item =
      (anchor && reader ? document.getElementById("read-" + anchor) : null) ??
      document
        .elementFromPoint(x, mark)
        ?.closest<HTMLElement>("[data-reading]");
    // The center can fall in a gutter or be covered by a dialog.
    if (!item) {
      let best = Infinity;
      for (const node of document.querySelectorAll<HTMLElement>(
        "[data-reading]",
      )) {
        const r = node.getBoundingClientRect();
        if (r.bottom < 0 || r.top > innerHeight) continue;
        const distance = Math.abs((r.top + r.bottom) / 2 - mark);
        if (distance < best) {
          item = node;
          best = distance;
        }
      }
    }
    if (item && item.offsetHeight) {
      pos.anchor = item.dataset.reading;
      pos.offset =
        (mark - item.getBoundingClientRect().top) / item.offsetHeight;
    }
    return pos;
  }
  function capture(updateLink = false, anchor?: string) {
    if (returning) return;
    if (active !== page() || history.state?.current !== route.fullPath) return;
    const pos = snapshot(false, anchor);
    const content = document.querySelector(".reader");
    history.replaceState({ ...history.state, reading: pos }, "");
    if (updateLink && content && !route.query.media && !route.query.panel) {
      const hash = pos.anchor ? "#at-" + pos.anchor : "";
      if (hash !== route.hash)
        void router.replace({ query: route.query, hash });
    }
  }
  function scroll() {
    if (returning) {
      if (window.scrollY <= 0) finish();
      return;
    }
    clearTimeout(pending);
    pending = window.setTimeout(() => capture(true), 350);
  }
  const release = router.beforeEach((to, from) => {
    clearTimeout(pending);
    const media =
      to.path === from.path && !from.query.media ? to.query.media : undefined;
    capture(false, typeof media === "string" ? media : undefined);
  });
  window.addEventListener("scroll", scroll, { passive: true });
  const save = () => capture();
  // A phone may discard a background tab without firing pagehide.
  const saveIfHidden = () => {
    if (document.hidden) capture();
  };
  document.addEventListener("visibilitychange", saveIfHidden);
  window.addEventListener("pagehide", save, true);
  onBeforeUnmount(() => {
    capture();
    active = "";
    clearTimeout(pending);
    release();
    clearTimeout(settle);
    for (const event of inputs) window.removeEventListener(event, interrupt);
    window.removeEventListener("scroll", scroll);
    document.removeEventListener("visibilitychange", saveIfHidden);
    window.removeEventListener("pagehide", save, true);
  });
  function begin() {
    if (returning)
      window.scrollTo({ top: window.scrollY, behavior: "instant" });
    finish();
    moving.value = true;
    active = "";
    restoring.value = undefined;
    const prev: Position | undefined = history.state?.reading;
    if (prev?.page === page()) return prev;
    window.scrollTo(0, 0);
    const match = /^#at-([a-f0-9-]{36})$/.exec(route.hash);
    return match
      ? { page: page(), count: 0, y: 0, anchor: match[1], offset: 0.5 }
      : undefined;
  }
  // The masonry view normally mounts visible tiles only. Pin the target
  // for one layout pass so a deep link can measure an offscreen tile.
  const restoring = ref<string>();
  async function restore(pos: Position | undefined, valid: () => boolean) {
    // Reader and Wall now mount synchronously. Restore in the same rendering
    // turn so a delayed scrollTo cannot undo the first user scroll.
    restoring.value = pos?.anchor;
    await nextTick();
    if (!valid()) return;
    let y = pos?.y ?? 0;
    if (pos?.anchor) {
      const item = document.getElementById("read-" + pos.anchor);
      if (item) {
        // Closing a modal can change the root scroll container. Flush layout
        // before reading scrollY so both coordinates refer to the same frame.
        const rect = item.getBoundingClientRect();
        y =
          window.scrollY +
          rect.top +
          item.offsetHeight * (pos.offset ?? 0) -
          innerHeight / 2;
      }
    }
    if (pos) window.scrollTo(0, y);
    restoring.value = undefined;
    active = page();
    moving.value = false;
    capture();
  }
  return { begin, restore, top, moving, snapshot, restoring };
}
