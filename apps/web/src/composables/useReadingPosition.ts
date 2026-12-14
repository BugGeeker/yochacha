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
  function capture(updateLink = false) {
    if (returning) return;
    if (active !== page() || history.state?.current !== route.fullPath) return;
    const pos: Position = { page: active, y: window.scrollY, count: count() };
    const content = document.querySelector(".reader");
    if (content && pos.y > 0) {
      const bounds = content.getBoundingClientRect();
      const mark = innerHeight / 2;
      const item = document
        .elementFromPoint(bounds.left + bounds.width / 2, mark)
        ?.closest<HTMLElement>("[data-reading]");
      if (item) {
        pos.anchor = item.dataset.reading;
        pos.offset =
          (mark - item.getBoundingClientRect().top) / item.offsetHeight;
      }
    }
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
  const release = router.beforeEach(() => {
    clearTimeout(pending);
    capture();
  });
  window.addEventListener("scroll", scroll, { passive: true });
  const save = () => capture();
  window.addEventListener("pagehide", save, true);
  onBeforeUnmount(() => {
    capture();
    active = "";
    clearTimeout(pending);
    release();
    clearTimeout(settle);
    for (const event of inputs) window.removeEventListener(event, interrupt);
    window.removeEventListener("scroll", scroll);
    window.removeEventListener("pagehide", save, true);
  });
  function begin() {
    if (returning)
      window.scrollTo({ top: window.scrollY, behavior: "instant" });
    finish();
    moving.value = true;
    active = "";
    const prev: Position | undefined = history.state?.reading;
    if (prev?.page === page()) return prev;
    window.scrollTo(0, 0);
    const match = /^#at-([a-f0-9-]{36})$/.exec(route.hash);
    return match
      ? { page: page(), count: 0, y: 0, anchor: match[1], offset: 0.5 }
      : undefined;
  }
  async function restore(pos: Position | undefined, valid: () => boolean) {
    // Reader and Wall now mount synchronously. Restore in the same rendering
    // turn so a delayed scrollTo cannot undo the first user scroll.
    await nextTick();
    if (!valid()) return;
    let y = pos?.y ?? 0;
    if (pos?.anchor) {
      const item = document.getElementById("read-" + pos.anchor);
      if (item)
        y =
          window.scrollY +
          item.getBoundingClientRect().top +
          item.offsetHeight * (pos.offset ?? 0) -
          innerHeight / 2;
    }
    if (pos) window.scrollTo(0, y);
    active = page();
    moving.value = false;
    capture();
  }
  return { begin, restore, top, moving };
}
