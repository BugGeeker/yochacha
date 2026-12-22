import { onBeforeUnmount, onMounted, ref, type Ref } from "vue";

type Direction = -1 | 1;
const tapSlop = 7;
const maxTapMs = 500;
const maxScale = 6;
const translate = (x: number) => `translate3d(${x}px, 0, 0)`;
const clamp = (value: number, limit: number) =>
  Math.max(-limit, Math.min(limit, value));

function midpoint(a: Touch, b: Touch) {
  return {
    x: (a.clientX + b.clientX) / 2,
    y: (a.clientY + b.clientY) / 2,
    distance: Math.max(
      1,
      Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
    ),
  };
}

export function useViewerSwipe(
  zoom: Ref<boolean>,
  canMove: (direction: Direction) => boolean,
  go: (direction: Direction) => void,
  isImage: () => boolean,
  close: () => void,
) {
  const track = ref<HTMLElement>();
  let gesture:
    | {
        mode: "pending" | "swipe" | "pan";
        x: number;
        y: number;
        tap: boolean;
        lastX: number;
        lastTime: number;
        velocity: number;
      }
    | undefined;
  let animation: Animation | undefined;
  // Some engines dispatch a compatibility MouseEvent without pointerType.
  // Track the input source instead of delaying the next genuine click.
  let touchInput = false;
  function pointerDown(e: PointerEvent) {
    touchInput = e.pointerType === "touch";
  }
  let offset = 0;
  let scale = 1,
    x = 0,
    y = 0;
  let pinch:
    | {
        distance: number;
        scale: number;
        cx: number;
        cy: number;
        anchorX: number;
        anchorY: number;
      }
    | undefined;

  function reset() {
    gesture = undefined;
    pinch = undefined;
    animation?.cancel();
    animation = undefined;
    offset = x = y = 0;
    scale = 1;
    if (track.value) {
      track.value.style.transform = "";
      track.value.style.removeProperty("--image-transform");
    }
  }

  function settle(direction: Direction | 0) {
    const el = track.value;
    if (!el || animation) return;
    gesture = undefined;
    const target = -direction * el.clientWidth;
    const distance = Math.abs(target - offset);
    if (
      zoom.value ||
      scale > 1 ||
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
    if (!gesture && !pinch && canMove(direction)) settle(direction);
  }

  function cancel() {
    gesture = undefined;
    pinch = undefined;
    if (offset) settle(0);
  }

  // While the main image decodes, measure the visible part of the
  // object-fit: contain preview, excluding its letterbox.
  function imageBounds(el: HTMLElement) {
    const img =
      el.querySelector<HTMLImageElement>(".frame img:not(.pending)") ??
      el.querySelector<HTMLImageElement>(".viewer-slide.current img");
    if (!img?.naturalWidth) return;
    const rect = img.getBoundingClientRect();
    const fit = Math.min(
      rect.width / img.naturalWidth,
      rect.height / img.naturalHeight,
    );
    return {
      cx: rect.left + rect.width / 2,
      cy: rect.top + rect.height / 2,
      width: img.naturalWidth * fit,
      height: img.naturalHeight * fit,
    };
  }

  function transform(next: number, dx: number, dy: number) {
    const el = track.value!;
    const bounds = imageBounds(el);
    if (!bounds) return;
    const ratio = next / scale;
    x = clamp(dx, Math.max(0, (bounds.width * ratio - el.clientWidth) / 2));
    y = clamp(dy, Math.max(0, (bounds.height * ratio - el.clientHeight) / 2));
    scale = next;
    el.style.setProperty(
      "--image-transform",
      `translate3d(${x}px, ${y}px, 0) scale(${scale})`,
    );
  }

  function single(touch: Touch, time: number, tap: boolean) {
    gesture = {
      mode: scale > 1 ? "pan" : "pending",
      x: touch.clientX,
      y: touch.clientY,
      tap,
      lastX: touch.clientX,
      lastTime: time,
      velocity: 0,
    };
  }

  function start(e: TouchEvent) {
    const el = track.value;
    const [a, b] = e.touches;
    // Own only image touches. Cancelling the compatibility click also keeps a
    // touchend that closes the dialog from clicking through to the reader.
    if (isImage()) {
      touchInput = true;
      if (e.cancelable) e.preventDefault();
    }
    if (!el || !a || animation) return;
    if (b) {
      if (!isImage() || e.touches.length !== 2) return cancel();
      gesture = undefined;
      offset = 0;
      el.style.transform = "";
      const { left, top, width, height } = el.getBoundingClientRect();
      const cx = left + width / 2,
        cy = top + height / 2;
      const point = midpoint(a, b);
      // Measure from the start, so a temporarily clamped axis doesn't cause drift.
      pinch = {
        distance: point.distance,
        scale,
        cx,
        cy,
        anchorX: (point.x - cx - x) / scale,
        anchorY: (point.y - cy - y) / scale,
      };
      return;
    }
    if (!isImage() && (window.visualViewport?.scale ?? 1) > 1.01) return;
    // 留出原生视频进度条及播放控件的触摸区域。
    if (
      e.target instanceof HTMLVideoElement &&
      a.clientY >= e.target.getBoundingClientRect().bottom - 72
    )
      return;
    const bounds = isImage() && imageBounds(el);
    const tap =
      !!bounds &&
      Math.abs(a.clientX - bounds.cx) <= bounds.width / 2 &&
      Math.abs(a.clientY - bounds.cy) <= bounds.height / 2;
    single(a, e.timeStamp, tap);
  }

  function drag(e: TouchEvent) {
    const el = track.value;
    const [a, b] = e.touches;
    if (!el || !a) return;
    if (pinch && b) {
      if (e.cancelable) e.preventDefault();
      const next = midpoint(a, b);
      const s = Math.min(
        maxScale,
        Math.max(1, (pinch.scale * next.distance) / pinch.distance),
      );
      transform(
        s,
        next.x - pinch.cx - pinch.anchorX * s,
        next.y - pinch.cy - pinch.anchorY * s,
      );
      return;
    }
    const g = gesture;
    if (!g || b) return;
    const dx = a.clientX - g.x,
      dy = a.clientY - g.y;
    if (g.mode !== "swipe") {
      if ((g.tap || g.mode === "pending") && Math.hypot(dx, dy) < tapSlop)
        return;
      g.tap = false;
      if (g.mode === "pan") {
        if (e.cancelable) e.preventDefault();
        transform(scale, x + dx, y + dy);
        g.x = a.clientX;
        g.y = a.clientY;
        return;
      }
      if (Math.abs(dx) < Math.abs(dy) * 1.2) return cancel();
      g.mode = "swipe";
    }
    if (e.cancelable) e.preventDefault();
    if (zoom.value) return;
    const elapsed = e.timeStamp - g.lastTime;
    if (elapsed > 0) {
      g.velocity = (a.clientX - g.lastX) / elapsed;
      g.lastX = a.clientX;
      g.lastTime = e.timeStamp;
    }
    offset = canMove(dx < 0 ? 1 : -1)
      ? clamp(dx, el.clientWidth)
      : dx / (3 + Math.abs(dx) / 60);
    el.style.transform = translate(offset);
  }

  function end(e: TouchEvent) {
    if (isImage() && e.cancelable) e.preventDefault();
    if (pinch) {
      pinch = undefined;
      // A remaining finger may pan, never tap or start a page turn.
      if (e.touches.length === 1 && scale > 1)
        single(e.touches[0]!, e.timeStamp, false);
      return;
    }
    if (e.touches.length) return cancel();
    const g = gesture;
    gesture = undefined;
    if (!g) return;
    if (g.mode !== "swipe") {
      const last = e.changedTouches?.[0];
      if (
        g.tap &&
        e.timeStamp - g.lastTime <= maxTapMs &&
        (!last || Math.hypot(last.clientX - g.x, last.clientY - g.y) < tapSlop)
      )
        close();
      return;
    }
    const direction = offset < 0 ? 1 : -1;
    const distance = Math.abs(offset);
    const flick =
      distance >= 24 &&
      e.timeStamp - g.lastTime < 90 &&
      -direction * g.velocity > 0.45;
    const far = distance >= Math.min(96, track.value!.clientWidth * 0.23);
    settle(canMove(direction) && (far || flick) ? direction : 0);
  }

  function toggleZoom(e: MouseEvent) {
    if (
      animation ||
      (touchInput && e.detail) ||
      (e instanceof PointerEvent && e.pointerType === "touch")
    )
      return;
    reset();
    zoom.value = !zoom.value;
  }

  onMounted(() => window.addEventListener("resize", reset));
  onBeforeUnmount(() => {
    window.removeEventListener("resize", reset);
    reset();
  });
  return {
    track,
    pointerDown,
    start,
    drag,
    end,
    cancel,
    reset,
    move,
    toggleZoom,
  };
}
