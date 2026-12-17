import { onMounted, onBeforeUnmount, ref, reactive, watch } from "vue";
import type { Card } from "@yochacha/api-client";
export function useViewport(
  props: Readonly<{
    items: Card[];
    album?: Card;
    more: boolean;
    previous: boolean;
    start: number;
  }>,
  load: () => void,
  previous: () => void,
  report: (index: number, fraction: number) => void,
) {
  const times = new Map<string, number>();
  const sizes = reactive(new Map<string, string>());
  const near = reactive(new Set<string>()),
    visible = reactive(new Set<string>()),
    settled = reactive(new Set<string>());
  // 保留最近的空播放器节点、封面和播放选项，视频解码器仍随预加载窗口释放。
  const recentVideos = reactive(new Set<string>());
  const posterLimit = 12;
  const root = ref<HTMLElement>(),
    tail = ref<HTMLElement>();
  function observe(set: Set<string>, margin: number) {
    return new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const { reading: id, kind } = (e.target as HTMLElement).dataset;
          if (!id || tracked.get(id) !== e.target) continue;
          if (e.isIntersecting) set.add(id);
          // Ignore a late exit for a photo verified at the final position.
          else if (!settled.has(id)) set.delete(id);
          if (set === near && e.isIntersecting && kind === "video") {
            recentVideos.delete(id);
            recentVideos.add(id);
            if (recentVideos.size > posterLimit)
              recentVideos.delete(recentVideos.values().next().value!);
          }
        }
      },
      { rootMargin: margin + "px 0px" },
    );
  }
  const margin = Math.min(900, Math.max(300, Math.round(innerHeight * 0.5)));
  const preload = observe(near, margin),
    viewport = observe(visible, 0);
  const more = new IntersectionObserver(
    (entries) => {
      if (entries.some((e) => e.isIntersecting) && props.more) load();
    },
    { rootMargin: "1000px 0px" },
  );
  const head = new IntersectionObserver(
    (entries) => {
      if (
        props.previous &&
        entries.some(
          (e) => e.isIntersecting && e.target === root.value?.firstElementChild,
        )
      )
        previous();
    },
    { rootMargin: "1200px 0px" },
  );
  function firstAt(nodes: HTMLCollection, y: number) {
    let lo = 0,
      hi = nodes.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (nodes[mid]!.getBoundingClientRect().bottom < y) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }
  // A fling can end between observer deliveries. Check the final positions
  // once, including retained images which won't receive a new load event.
  let timer: number | undefined;
  function settle() {
    const nodes = root.value?.children;
    if (!nodes?.length) return;
    const nearby = new Set<string>();
    for (let i = firstAt(nodes, -margin); i < nodes.length; i++) {
      const el = nodes[i] as HTMLElement;
      const rect = el.getBoundingClientRect();
      if (rect.top > innerHeight + margin) break;
      const id = el.dataset.reading;
      if (!id || el.dataset.kind !== "image" || rect.bottom < -margin) continue;
      nearby.add(id);
      near.add(id);
      if (rect.top < innerHeight && rect.bottom > 0) {
        visible.add(id);
        settled.add(id);
      }
    }
    for (const id of near)
      if (
        !nearby.has(id) &&
        tracked.get(id)?.getAttribute("data-kind") === "image"
      )
        near.delete(id);
    for (const id of visible)
      if (
        !settled.has(id) &&
        tracked.get(id)?.getAttribute("data-kind") === "image"
      )
        visible.delete(id);
  }
  function progress() {
    if (settled.size) settled.clear();
    clearTimeout(timer);
    timer = window.setTimeout(settle, 120);
    const nodes = root.value?.children;
    if (!props.album || !nodes?.length) return;
    const lo = firstAt(nodes, innerHeight / 2);
    const page = document.documentElement;
    const range = page.scrollHeight - page.clientHeight;
    const fraction = range > 0 ? Math.min(1, Math.max(0, scrollY / range)) : 0;
    const index = props.start + lo;
    // A sliding window has no document-wide scroll range. Keep progress
    // relative to the entire collection, including the current item.
    if (props.album.count > nodes.length) {
      const r = nodes[lo]!.getBoundingClientRect();
      const part = Math.max(
        0,
        Math.min(1, (innerHeight / 2 - r.top) / Math.max(1, r.height)),
      );
      const atTop = props.start === 0 && scrollY <= 0;
      const atEnd =
        props.start + nodes.length === props.album.count &&
        scrollY >= range - 1;
      report(
        index + 1,
        atTop ? 0 : atEnd ? 1 : (index + part) / props.album.count,
      );
    } else report(index + 1, fraction);
  }
  const layout = new ResizeObserver(progress);
  const tracked = new Map<string, Element>();
  watch(
    [root, () => props.items],
    ([section, items]) => {
      if (!section) return;
      // Read the latest list and its DOM together, including after page shifts.
      const current = new Set(items.map((item) => item.id));
      for (const [id, node] of tracked)
        if (!current.has(id)) {
          preload.unobserve(node);
          viewport.unobserve(node);
          times.delete(id);
          sizes.delete(id);
          tracked.delete(id);
          near.delete(id);
          recentVideos.delete(id);
          visible.delete(id);
        }
      items.forEach(({ id }, i) => {
        const el = section.children[i];
        const old = tracked.get(id);
        if (!el || old === el) return;
        if (old) {
          preload.unobserve(old);
          viewport.unobserve(old);
        }
        tracked.set(id, el);
        preload.observe(el);
        viewport.observe(el);
      });
      progress();
    },
    { flush: "post" },
  );
  watch(
    [() => props.previous, () => props.items],
    () => {
      head.disconnect();
      const first = root.value?.firstElementChild;
      if (first && props.previous) head.observe(first);
    },
    { flush: "post" },
  );
  watch(
    () => props.more,
    () => {
      if (tail.value) {
        more.unobserve(tail.value);
        more.observe(tail.value);
      }
    },
    { flush: "post" },
  );
  onMounted(() => {
    if (tail.value) more.observe(tail.value);
    if (props.previous && root.value?.firstElementChild)
      head.observe(root.value.firstElementChild);
    if (props.album) layout.observe(document.body);
    window.addEventListener("scroll", progress, { passive: true });
    window.addEventListener("resize", progress);
  });
  onBeforeUnmount(() => {
    clearTimeout(timer);
    layout.disconnect();
    preload.disconnect();
    viewport.disconnect();
    more.disconnect();
    head.disconnect();
    window.removeEventListener("scroll", progress);
    window.removeEventListener("resize", progress);
  });
  return { near, visible, settled, recentVideos, root, tail, times, sizes };
}
