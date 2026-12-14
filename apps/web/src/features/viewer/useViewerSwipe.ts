import { onBeforeUnmount, onMounted, ref, type Ref } from "vue";

type Direction = -1 | 1;
const translate = (x: number) => `translate3d(${x}px, 0, 0)`;

export function useViewerSwipe(
  zoom: Ref<boolean>,
  canMove: (direction: Direction) => boolean,
  go: (direction: Direction) => void,
) {
  const track = ref<HTMLElement>();
  let gesture:
    | {
        x: number;
        y: number;
        width: number;
        horizontal: boolean;
        lastX: number;
        lastTime: number;
        velocity: number;
      }
    | undefined;
  let animation: Animation | undefined;
  let offset = 0;
  let suppressClickUntil = 0;

  function reset() {
    gesture = undefined;
    animation?.cancel();
    animation = undefined;
    offset = 0;
    if (track.value) track.value.style.transform = "";
  }

  function settle(direction: Direction | 0) {
    const el = track.value;
    if (!el || animation) return;
    gesture = undefined;
    const target = -direction * el.clientWidth;
    const distance = Math.abs(target - offset);
    if (
      zoom.value ||
      distance < 1 ||
      matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      reset();
      if (direction) go(direction);
      return;
    }
    const slide = el.animate(
      [{ transform: translate(offset) }, { transform: translate(target) }],
      {
        duration: direction ? 150 + (120 * distance) / el.clientWidth : 200,
        easing: "cubic-bezier(.22,.75,.22,1)",
        fill: "forwards",
      },
    );
    animation = slide;
    // 路由更新后再复位，使邻图在原图加载期间留在画面中心。
    slide.onfinish = () => {
      if (animation !== slide) return;
      if (direction && canMove(direction)) go(direction);
      else reset();
    };
  }

  function move(direction: Direction) {
    if (!gesture && canMove(direction)) settle(direction);
  }

  function cancel() {
    if (gesture) settle(0);
  }

  function start(e: TouchEvent) {
    const touch = e.touches[0];
    if (!touch || e.touches.length !== 1) return cancel();
    if (!track.value || animation || (window.visualViewport?.scale ?? 1) > 1.01)
      return;
    // 留出原生视频进度条及播放控件的触摸区域。
    if (
      e.target instanceof HTMLVideoElement &&
      touch.clientY >= e.target.getBoundingClientRect().bottom - 72
    )
      return;
    gesture = {
      x: touch.clientX,
      y: touch.clientY,
      width: track.value.clientWidth,
      horizontal: false,
      lastX: touch.clientX,
      lastTime: e.timeStamp,
      velocity: 0,
    };
  }

  function drag(e: TouchEvent) {
    const g = gesture;
    const touch = e.touches[0];
    if (!g || !track.value) return;
    if (!touch || e.touches.length !== 1) return cancel();
    const dx = touch.clientX - g.x;
    if (!g.horizontal) {
      const dy = touch.clientY - g.y;
      if (Math.hypot(dx, dy) < 7) return;
      if (Math.abs(dx) < Math.abs(dy) * 1.2) return cancel();
      g.horizontal = true;
    }
    if (e.cancelable) e.preventDefault();
    // While zoomed, consume horizontal drags without moving the track.
    if (zoom.value) return;
    const elapsed = e.timeStamp - g.lastTime;
    if (elapsed > 0) {
      g.velocity = (touch.clientX - g.lastX) / elapsed;
      g.lastX = touch.clientX;
      g.lastTime = e.timeStamp;
    }
    offset = canMove(dx < 0 ? 1 : -1)
      ? Math.max(-g.width, Math.min(g.width, dx))
      : dx / (3 + Math.abs(dx) / 60);
    track.value.style.transform = translate(offset);
  }

  function end(e: TouchEvent) {
    const g = gesture;
    if (!g) return;
    // After a drag Chromium can suppress the next synthetic click. Recognize
    // a single tap on the image directly, leaving vertical pan and pinch native.
    if (zoom.value) {
      gesture = undefined;
      if (
        !g.horizontal &&
        e.target instanceof HTMLImageElement &&
        e.cancelable
      ) {
        e.preventDefault();
        zoom.value = false;
      }
      return;
    }
    if (!g.horizontal) {
      gesture = undefined;
      return;
    }
    suppressClickUntil = performance.now() + 250;
    const direction = offset < 0 ? 1 : -1;
    const distance = Math.abs(offset);
    const flick =
      distance >= 24 &&
      e.timeStamp - g.lastTime < 90 &&
      -direction * g.velocity > 0.45;
    const far = distance >= Math.min(96, g.width * 0.23);
    settle(canMove(direction) && (far || flick) ? direction : 0);
  }

  function toggleZoom() {
    if (!animation && performance.now() >= suppressClickUntil)
      zoom.value = !zoom.value;
  }

  onMounted(() => window.addEventListener("resize", reset));
  onBeforeUnmount(() => {
    window.removeEventListener("resize", reset);
    reset();
  });
  return { track, start, drag, end, cancel, reset, move, toggleZoom };
}
