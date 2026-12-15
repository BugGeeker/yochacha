import {
  onMounted,
  onBeforeUnmount,
  ref,
  reactive,
  watch,
  nextTick,
} from "vue";
import type { Card } from "@yochacha/api-client";
import { skinTone } from "../../skinTone";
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
    visible = reactive(new Set<string>());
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
          if (set === visible && kind === "image" && skinTone.value === "off")
            continue;
          if (e.isIntersecting) set.add(id);
          else set.delete(id);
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
  const preload = observe(
      near,
      Math.min(900, Math.max(300, Math.round(innerHeight * 0.5))),
    ),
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
  function progress() {
    const nodes = root.value?.children;
    if (!props.album || !nodes?.length) return;
    let lo = 0,
      hi = nodes.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (nodes[mid]!.getBoundingClientRect().bottom < innerHeight / 2)
        lo = mid + 1;
      else hi = mid;
    }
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
    () => skinTone.value !== "off",
    (enabled) => {
      for (const [id, node] of tracked) {
        if (node.getAttribute("data-kind") !== "image") continue;
        if (enabled) viewport.observe(node);
        else {
          viewport.unobserve(node);
          visible.delete(id);
        }
      }
    },
  );
  watch(
    () => props.items,
    async (items) => {
      await nextTick();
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
      items.forEach(({ id, kind }, i) => {
        const el = root.value?.children[i];
        if (!el || tracked.has(id)) return;
        tracked.set(id, el);
        preload.observe(el);
        if (kind === "video" || skinTone.value !== "off") viewport.observe(el);
      });
      progress();
    },
    { immediate: true },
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
    layout.disconnect();
    preload.disconnect();
    viewport.disconnect();
    more.disconnect();
    head.disconnect();
    window.removeEventListener("scroll", progress);
    window.removeEventListener("resize", progress);
  });
  return { near, visible, recentVideos, root, tail, times, sizes };
}
