import { onBeforeUnmount, ref, watch } from "vue";

export function useBackToTop(blocked: () => boolean) {
  const visible = ref(false);
  let timer = 0,
    frame = 0,
    previous = offset(),
    distance = 0;
  function offset() {
    const end = Math.max(
      0,
      document.documentElement.scrollHeight - innerHeight,
    );
    return Math.min(end, Math.max(0, window.scrollY));
  }
  function hide() {
    previous = offset();
    distance = 0;
    visible.value = false;
    clearTimeout(timer);
  }
  function fade() {
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      if (!document.activeElement?.matches(".back-to-top")) hide();
    }, 2000);
  }
  function obstructed() {
    const end = document.querySelector(".reading-end")?.getBoundingClientRect();
    if (end && end.top < innerHeight && end.bottom > 0) return true;
    const box = document.querySelector(".back-to-top")?.getBoundingClientRect();
    if (!box) return true;
    for (const video of document.querySelectorAll(".reader video[controls]")) {
      const v = video.getBoundingClientRect();
      if (
        v.left < box.right &&
        v.right > box.left &&
        v.bottom - 80 < box.bottom &&
        v.bottom > box.top - 6
      )
        return true;
    }
    return false;
  }
  function measure() {
    frame = 0;
    const y = offset(),
      delta = previous - y;
    previous = y;
    if (
      blocked() ||
      document.fullscreenElement ||
      y <= innerHeight ||
      delta < -2
    ) {
      hide();
      return;
    }
    distance = Math.max(0, distance + delta);
    if (distance >= 24) {
      if (obstructed()) {
        hide();
        return;
      }
      visible.value = true;
      fade();
    }
  }
  function scroll() {
    if (!frame) frame = requestAnimationFrame(measure);
  }
  function focusOut(e: FocusEvent) {
    if (e.target instanceof Element && e.target.matches(".back-to-top")) fade();
  }
  watch(blocked, hide, { flush: "sync" });
  window.addEventListener("scroll", scroll, { passive: true });
  window.addEventListener("resize", hide);
  document.addEventListener("fullscreenchange", hide);
  document.addEventListener("visibilitychange", hide);
  document.addEventListener("focusout", focusOut);
  onBeforeUnmount(() => {
    cancelAnimationFrame(frame);
    clearTimeout(timer);
    window.removeEventListener("scroll", scroll);
    window.removeEventListener("resize", hide);
    document.removeEventListener("fullscreenchange", hide);
    document.removeEventListener("visibilitychange", hide);
    document.removeEventListener("focusout", focusOut);
  });
  return visible;
}
