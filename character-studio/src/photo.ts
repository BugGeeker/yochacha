import * as T from "three";
import type { Doc } from "./store";
export function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob),
    el = document.createElement("a");
  el.href = url;
  el.download = name;
  el.click();
  setTimeout(() => URL.revokeObjectURL(url), 15000);
}
export const saveJSON = (data: unknown, name: string) =>
  download(
    new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
    name + ".json",
  );
export function backdrop(b: Doc["bg"], ratio: number, im?: HTMLImageElement) {
  if (b.type === "透明") return null;
  if (b.type === "纯色") return new T.Color(b.a);
  const c = document.createElement("canvas");
  c.width = 2048;
  c.height = Math.min(4096, Math.ceil(2048 / ratio));
  const ctx = c.getContext("2d")!,
    w = c.width,
    h = c.height;
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, b.a);
  g.addColorStop(1, b.b);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  if (b.type === "品牌") {
    ctx.fillStyle = "#ff9555";
    ctx.beginPath();
    ctx.arc(w * 0.21, h * 0.23, Math.min(w, h) * 0.102, 0, 7);
    ctx.fill();
    ctx.fillStyle = "#ada2ff45";
    ctx.beginPath();
    ctx.moveTo(0, h * 0.52);
    ctx.lineTo(w * 0.5, h * 0.81);
    ctx.lineTo(w, h * 0.52);
    ctx.lineTo(w, h);
    ctx.lineTo(0, h);
    ctx.fill();
  }
  if (b.type === "图片" && im) {
    const rw = im.width / im.height,
      iw = rw > ratio ? (w * rw) / ratio : w,
      ih = rw > ratio ? h : (h * ratio) / rw;
    ctx.drawImage(im, (w - iw) / 2, (h - ih) / 2, iw, ih);
  }
  const tex = new T.CanvasTexture(c);
  tex.colorSpace = T.SRGBColorSpace;
  return tex;
}
export function shadow() {
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const ctx = c.getContext("2d")!,
    g = ctx.createRadialGradient(128, 128, 0, 128, 128, 128);
  g.addColorStop(0, "#231442b0");
  g.addColorStop(0.48, "#281b505a");
  g.addColorStop(1, "#281b5000");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 256);
  const mesh = new T.Mesh(
    new T.PlaneGeometry(1, 1),
    new T.MeshBasicMaterial({
      map: new T.CanvasTexture(c),
      transparent: true,
      depthWrite: false,
    }),
  );
  mesh.position.y = -0.004;
  mesh.rotation.x = -Math.PI / 2;
  return mesh;
}
export async function capture(
  gl: T.WebGLRenderer,
  scene: T.Scene,
  camera: T.Camera,
  out: Doc["out"],
) {
  const { w, h, ss, format } = out,
    W = w * ss,
    H = h * ss;
  const ctx = gl.getContext(),
    max = Math.min(
      gl.capabilities.maxTextureSize,
      ctx.getParameter(ctx.MAX_RENDERBUFFER_SIZE),
    );
  if (
    ![w, h, ss].every((x) => Number.isSafeInteger(x) && x > 0) ||
    Math.max(W, H) > max ||
    W * H > 33554432
  )
    throw Error(
      "超出 GPU 上限 " + max + " px 或单次 32 MP 预算，请降低分辨率或超采样",
    );
  const target = new T.WebGLRenderTarget(W, H, {
    samples: Math.min(4, gl.capabilities.maxSamples),
    type: T.UnsignedByteType,
    colorSpace: T.SRGBColorSpace,
  });
  const prev = gl.getRenderTarget(),
    bg = scene.background,
    alpha = gl.getClearAlpha(),
    color = gl.getClearColor(new T.Color());
  const raw = new Uint8Array(W * H * 4);
  try {
    if (format === "透明 PNG") scene.background = null;
    if (format === "JPEG" && !scene.background)
      scene.background = new T.Color(0xffffff);
    gl.setClearColor(0, 0);
    gl.setRenderTarget(target);
    gl.render(scene, camera);
    gl.readRenderTargetPixels(target, 0, 0, W, H, raw);
  } finally {
    gl.setRenderTarget(prev);
    target.dispose();
    scene.background = bg;
    gl.setClearColor(color, alpha);
  }
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const canvas = c.getContext("2d")!,
    pixels = canvas.createImageData(w, h);
  // MSAA resolves to premultiplied linear colour before sRGB encoding.
  const linear = Array.from(
    { length: 256 },
    (_, i) =>
      T.ColorManagement.toWorkingColorSpace(
        new T.Color(i / 255, 0, 0),
        T.SRGBColorSpace,
      ).r,
  );
  const srgb = (x: number) =>
    255 * (x < 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const start = 4 * ((h - 1 - y) * ss * W + x * ss),
        i = (y * w + x) * 4;
      if (ss === 1 && raw[start + 3] === 255) {
        pixels.data[i] = raw[start];
        pixels.data[i + 1] = raw[start + 1];
        pixels.data[i + 2] = raw[start + 2];
        pixels.data[i + 3] = 255;
        continue;
      }
      let a = 0,
        r = 0,
        g = 0,
        b = 0;
      for (let v = 0; v < ss; v++)
        for (let u = 0; u < ss; u++) {
          const j = start + 4 * (v * W + u);
          a += raw[j + 3] / 255;
          r += linear[raw[j]];
          g += linear[raw[j + 1]];
          b += linear[raw[j + 2]];
        }
      if (a) {
        pixels.data[i] = srgb(r / a);
        pixels.data[i + 1] = srgb(g / a);
        pixels.data[i + 2] = srgb(b / a);
        pixels.data[i + 3] = (a * 255) / (ss * ss);
      }
    }
  canvas.putImageData(pixels, 0, 0);
  return new Promise<Blob>((resolve, reject) =>
    c.toBlob(
      (blob) => (blob ? resolve(blob) : reject(Error("图片编码失败"))),
      format === "JPEG" ? "image/jpeg" : "image/png",
      0.96,
    ),
  );
}
