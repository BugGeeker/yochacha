import type { ObjectDirective } from "vue";
import type { SkinTone } from "../../skinTone";
import { makeRenderer } from "./skinShader";

// A still canvas must never cover a playing GIF, APNG, animated WebP or AVIF.
export async function animated(blob: Blob) {
  if (blob.type === "image/gif") return true;
  if (!["image/png", "image/webp", "image/avif"].includes(blob.type))
    return false;
  const bytes = new Uint8Array(
    await blob.slice(0, blob.type === "image/png" ? 65536 : 64).arrayBuffer(),
  );
  if (blob.type === "image/webp") return bytes[12] === 86 && !!(bytes[20]! & 2);
  if (blob.type === "image/avif")
    return new TextDecoder().decode(bytes).includes("avis");
  const view = new DataView(bytes.buffer);
  // acTL precedes the first IDAT. Unknown or very large headers stay native.
  for (let i = 8; i + 8 <= bytes.length; i += 12 + view.getUint32(i)) {
    const tag = view.getUint32(i + 4);
    if (tag === 0x6163544c) return true;
    if (tag === 0x49444154) return false;
  }
  return true;
}

// Reuse a single WebGL context for all stills. Each visible image only retains
// its own output bitmap, with the original img still handling layout and input.
let shared: ReturnType<typeof makeRenderer> | undefined;
let expiry: number;
function render(img: HTMLImageElement, tone: Exclude<SkinTone, "off">) {
  if (!shared || shared.lost()) shared = makeRenderer();
  clearTimeout(expiry);
  expiry = window.setTimeout(() => {
    shared?.dispose();
    shared = undefined;
  }, 5000);

  // Downsample to display pixels before uploading. This avoids aliasing fine
  // skin texture, and bounds the texture size even for very large originals.
  const w = img.naturalWidth,
    h = img.naturalHeight;
  const scale = Math.min(
    1,
    devicePixelRatio * Math.min(img.clientWidth / w, img.clientHeight / h),
  );
  const width = Math.max(1, Math.round(w * scale)),
    height = Math.max(1, Math.round(h * scale));
  if (!scale || width * height > 16_777_216) return;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  canvas.className = "tone-image";
  canvas.setAttribute("aria-hidden", "true");
  canvas.style.maxWidth = img.style.maxWidth;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  if (scale < 1) {
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, 0, 0, width, height);
    shared.paint(canvas, tone);
    ctx.globalCompositeOperation = "copy";
  } else shared.paint(img, tone);
  ctx.drawImage(shared.canvas, 0, 0);
  return canvas;
}

const cleanups = new WeakMap<HTMLImageElement, () => void>();
function update(img: HTMLImageElement, tone?: SkinTone) {
  cleanups.get(img)?.();
  cleanups.delete(img);
  if (!tone || tone === "off") return;
  let canvas: HTMLCanvasElement | undefined;
  function clear() {
    canvas?.remove();
    canvas = undefined;
    delete img.dataset.toned;
  }
  const draw = () => {
    if (!img.isConnected || !img.complete || !img.naturalWidth) return;
    clear();
    try {
      canvas = render(img, tone);
      if (canvas) {
        img.after(canvas);
        img.dataset.toned = "";
      }
    } catch {
      // Texture access, size and context creation can fail independently of decoding.
    }
  };
  const observer = new ResizeObserver(draw);
  // Observe only while visible, and redraw when zoom or layout changes.
  const ready = () => observer.observe(img);
  if (img.complete) ready();
  else img.addEventListener("load", ready, { once: true });
  cleanups.set(img, () => {
    observer.disconnect();
    img.removeEventListener("load", ready);
    clear();
  });
}

export const vToneImage: ObjectDirective<
  HTMLImageElement,
  SkinTone | undefined
> = {
  mounted(img, { value }) {
    update(img, value);
  },
  updated(img, { value, oldValue }, node, old) {
    if (value !== oldValue || node.props?.src !== old?.props?.src)
      update(img, value);
  },
  unmounted(img) {
    cleanups.get(img)?.();
    cleanups.delete(img);
  },
};
