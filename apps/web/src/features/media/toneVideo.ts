import type { ObjectDirective } from "vue";
import type { SkinTone } from "../../skinTone";
import { makeRenderer, type ActiveTone } from "./skinShader";

// Keep native decoding, audio, seeking and controls. The overlay owns no URL.
function attach(video: HTMLVideoElement, tone: ActiveTone) {
  const events = new AbortController();
  const options = { signal: events.signal };
  let renderer: ReturnType<typeof makeRenderer> | undefined;
  let frame: number | undefined;
  let timer: number | undefined;
  let blocked = false;
  let quality: VideoPlaybackQuality | undefined;
  let external = false;
  let paintedAt = 0;
  let samples = 0,
    skipped = 0,
    last = 0;
  function stop() {
    if (frame !== undefined) video.cancelVideoFrameCallback(frame);
    frame = undefined;
    if (renderer) {
      clearTimeout(timer);
      timer = undefined;
      renderer.canvas.removeEventListener("webglcontextlost", fail);
      renderer.canvas.remove();
      renderer.dispose();
      renderer = undefined;
    }
    quality = undefined;
    samples = skipped = last = 0;
  }
  function fail() {
    blocked = true;
    stop();
  }
  function paint() {
    if (
      blocked ||
      external ||
      video.readyState < 2 ||
      video.seeking ||
      document.hidden
    )
      return;
    try {
      if (!renderer) {
        renderer = makeRenderer();
        const layer = renderer.canvas;
        layer.className = "tone-video";
        layer.setAttribute("aria-hidden", "true");
        layer.addEventListener("webglcontextlost", fail);
        video.after(layer);
        showControls();
      }
      renderer.paint(video, tone);
      paintedAt = video.currentTime;
      renderer.canvas.hidden = false;
      renderer.canvas.classList.toggle("resting", video.paused);
      if (!video.paused && !video.ended && frame === undefined)
        frame = video.requestVideoFrameCallback(onFrame);
    } catch {
      fail();
    }
  }
  function onFrame(_: number, meta: VideoFrameCallbackMetadata) {
    frame = undefined;
    // Count skipped presented frames over a sustained interval, not a single seek.
    if (last && meta.presentedFrames > last)
      skipped += meta.presentedFrames - last - 1;
    last = meta.presentedFrames;
    if (!samples) quality = video.getVideoPlaybackQuality?.();
    if (++samples >= 45) {
      const current = video.getVideoPlaybackQuality?.();
      if (
        skipped > 15 ||
        (quality &&
          current &&
          current.droppedVideoFrames - quality.droppedVideoFrames > 15)
      )
        return fail();
      samples = skipped = 0;
    }
    paint();
  }
  function mode(event?: Event) {
    const wasExternal = external;
    const native = video as HTMLVideoElement & {
      webkitDisplayingFullscreen?: boolean;
      webkitPresentationMode?: string;
    };
    external = !!(
      document.pictureInPictureElement === video ||
      document.fullscreenElement === video ||
      native.webkitDisplayingFullscreen ||
      native.webkitPresentationMode === "picture-in-picture" ||
      native.webkitPresentationMode === "fullscreen"
    );
    if (event?.type === "webkitbeginfullscreen") external = true;
    if (event?.type === "webkitendfullscreen") external = false;
    if (wasExternal && !external) blocked = false;
    if (external || document.hidden) stop();
    else paint();
  }
  function showControls(e?: Event) {
    if (!renderer) return;
    const layer = renderer.canvas;
    // Pointer transparency alone doesn't make the native controls visible.
    layer.classList.add("controls");
    layer.classList.toggle(
      "touch",
      e instanceof PointerEvent && e.pointerType === "touch",
    );
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      layer.classList.remove("controls", "touch");
      timer = undefined;
    }, 3500);
  }
  for (const name of ["pointermove", "pointerdown", "keydown", "focus"])
    video.addEventListener(name, showControls, options);
  for (const name of ["loadeddata", "playing", "pause", "seeked", "resize"])
    video.addEventListener(name, paint, options);
  for (const name of [
    "enterpictureinpicture",
    "leavepictureinpicture",
    "webkitbeginfullscreen",
    "webkitendfullscreen",
    "webkitpresentationmodechanged",
  ])
    video.addEventListener(name, mode, options);
  document.addEventListener("fullscreenchange", mode, options);
  document.addEventListener("visibilitychange", mode, options);
  video.addEventListener(
    "seeking",
    () => {
      last = samples = skipped = 0;
      if (renderer) renderer.canvas.hidden = true;
    },
    options,
  );
  video.addEventListener(
    "timeupdate",
    () => {
      // Some players stop delivering frame callbacks while the native stream
      // keeps advancing. Never leave the last composited frame on top.
      if (
        renderer &&
        !renderer.canvas.hidden &&
        !video.paused &&
        !video.seeking &&
        Math.abs(video.currentTime - paintedAt) > 1
      )
        fail();
    },
    options,
  );
  video.addEventListener("emptied", stop, options);
  mode();
  return () => {
    events.abort();
    clearTimeout(timer);
    stop();
  };
}
const bindings = new WeakMap<HTMLVideoElement, () => void>();
function bind(el: HTMLVideoElement, tone: SkinTone) {
  bindings.get(el)?.();
  bindings.delete(el);
  if (tone !== "off" && typeof el.requestVideoFrameCallback === "function")
    bindings.set(el, attach(el, tone));
}
export const vToneVideo: ObjectDirective<HTMLVideoElement, SkinTone> = {
  mounted(el, { value }) {
    bind(el, value);
  },
  updated(el, { value, oldValue }) {
    if (value !== oldValue) bind(el, value);
  },
  unmounted(el) {
    bind(el, "off");
  },
};
