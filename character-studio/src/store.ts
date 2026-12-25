import { Euler, MathUtils, Quaternion, Vector3 } from "three";
import { create } from "zustand";
export type Vec = [number, number, number];
export type Quat = [number, number, number, number];
export type Weights = Record<string, number>;
export interface Pose {
  rot: Record<string, Quat>;
  lift: number;
  targets: Record<string, Vec>;
}
export interface MapFile {
  version: string;
  joints: Record<string, { limit: Vec; parent: string | null }>;
  poses: Record<string, Record<string, Vec | number>>;
  faces: Record<string, Weights>;
  materials: Record<string, { shade: number; outline: boolean }>;
}
export const xyz = (q: Quat): Vec =>
  new Euler()
    .setFromQuaternion(new Quaternion(...q), "ZYX")
    .toArray()
    .slice(0, 3)
    .map((v) => MathUtils.radToDeg(Number(v))) as Vec;
export function quat(v: Vec): Quat {
  return new Quaternion()
    .setFromEuler(new Euler(...(v.map(MathUtils.degToRad) as Vec), "ZYX"))
    .toArray();
}
export const id: Quat = [0, 0, 0, 1];
export function preset(data: MapFile["poses"][string]): Pose {
  const pose: Pose = { rot: {}, lift: 0, targets: {} };
  for (const [k, v] of Object.entries(data))
    if (typeof v === "number") pose.lift = v;
    else pose.rot[k] = quat(v);
  return pose;
}
export function mirror(p: Pose): Pose {
  const r = preset({});
  r.lift = p.lift;
  const flip = (s: string) =>
    s.replace(/\.[LR]$/, (x) => (x === ".L" ? ".R" : ".L"));
  for (const [k, [x, y, z, w]] of Object.entries(p.rot))
    r.rot[flip(k)] = [x, -y, -z, w];
  for (const [k, [x, y, z]] of Object.entries(p.targets))
    r.targets[flip(k)] = [-x, y, z];
  return r;
}
export function limit(q: Quaternion, lim: Vec): Quat {
  const a = xyz(q.normalize().toArray());
  return quat(a.map((v, i) => MathUtils.clamp(v, -lim[i], lim[i])) as Vec);
}
export function mixFace(face: Weights, strength: number, blink = 0) {
  const out: Weights = {};
  for (const [k, v] of Object.entries(face))
    out[k] = MathUtils.clamp(v * strength, 0, 1);
  for (const side of ["Left", "Right"]) {
    const j = "Joy" + side,
      w = "Wink" + side;
    out[w] = Math.min(1 - (out[j] || 0), Math.max(blink, out[w] || 0));
  }
  const open =
    1 -
    Math.max(
      ...["Left", "Right"].map((s) => out["Wink" + s] + (out["Joy" + s] || 0)),
    );
  for (const k of ["Wide", "LookLeft", "LookRight", "LookUp", "LookDown"])
    if (out[k]) out[k] *= open;
  return out;
}
export const cam = (
  pos: Vec = [0, 2.05, 8.6],
  target: Vec = [0, 1.8, 0],
  fov = 28,
) => ({ pos, target, fov, roll: 0, ortho: false, zoom: 1, lock: false });
export const cameras: Record<string, ReturnType<typeof cam>> = {
  正面全身: cam(),
  半身: cam([0, 2.7, 5.85], [0, 2.38, 0]),
  面部特写: cam([0, 2.55, 3.97], [0, 2.38, 0]),
  四分之三: cam([6, 2.3, 6]),
  正侧面: cam([8.6, 2, 0]),
  背面: cam([0, 2.1, -8.6]),
  俯视: cam([1, 7, 6.6]),
  仰视: cam([-2, -1.6, 7.7]),
  产品宣传: cam([2.8, 2.35, 8.5], [0.84, 1.8, 0]),
  头像: cam([1, 2.75, 5.6], [0, 2.39, 0]),
};
export const light = (
  key = 1,
  fill = 0.36,
  rim = 0.26,
  ambient = 0.62,
  color = "#fff4ed",
  az = -38,
  alt = 42,
) => ({
  key,
  fill,
  rim,
  ambient,
  color,
  az,
  alt,
  fillColor: "#d7d6ff",
  rimColor: "#ffe0c6",
  shadow: true,
  soft: 0.67,
});
export const lights: Record<string, ReturnType<typeof light>> = {
  柔和棚拍: light(),
  明亮日系: light(1.16, 0.53, 0.17, 0.77, "#fffaf3"),
  品牌宣传: light(1.13, 0.39, 0.5, 0.5, "#ffede7", 28),
  温暖夕阳: light(1.24, 0.3, 0.67, 0.48, "#ffba81", -62, 15),
  冷色科技: light(1.13, 0.44, 0.55, 0.54, "#a6daff", 40),
  高对比轮廓光: light(1.4, 0.19, 1, 0.33, "#fff6ed", -73),
};
export const bg = (type = "渐变", a = "#c8c2ed", b = "#fff0e0") => ({
  type,
  a,
  b,
  image: "",
  ground: true,
});
export const scenes: Record<string, ReturnType<typeof bg>> = {
  暮紫奶杏: bg(),
  私匣夜色: bg("品牌", "#272442", "#7065a8"),
  青瓷雾: bg("渐变", "#a7cfd4", "#ebf7eb"),
  蜜桃汽水: bg("渐变", "#ffb99c", "#fff1d2"),
  白色棚拍: bg("纯色", "#ffffff"),
  透明底: bg("透明"),
};
export const initial = () => ({
  version: "yuzu-1",
  pose: preset({}),
  poseName: "自然站立",
  face: {} as Weights,
  faceName: "Neutral",
  strength: 1,
  cam: cam(),
  light: light(),
  bg: bg(),
  mat: { outline: 1, shade: "#aa94d8", face: 0.42, steps: 1 },
  out: { w: 2048, h: 2048, format: "PNG", ss: 1 },
});
export type Doc = ReturnType<typeof initial>;
export type Library = {
  pose: Record<string, Pose>;
  face: Record<string, Weights>;
  cam: Record<string, Doc["cam"]>;
  light: Record<string, Doc["light"]>;
};
export function checkPose(p: Pose, map: MapFile) {
  const vec = (v: number[], n: number) =>
    Array.isArray(v) && v.length === n && v.every(Number.isFinite);
  if (
    !p ||
    !Number.isFinite(p.lift) ||
    !p.rot ||
    !p.targets ||
    Object.entries(p.rot).some(
      ([k, q]) =>
        !Object.hasOwn(map.joints, k) ||
        !vec(q, 4) ||
        Math.abs(Math.hypot(...q) - 1) > 0.002,
    ) ||
    Object.entries(p.targets).some(
      ([k, v]) => !Object.hasOwn(map.joints, k) || !vec(v, 3),
    )
  )
    throw Error("姿势与当前骨架不兼容");
  return p;
}
export function decode(s: string, map: MapFile): Doc {
  const d: Doc = JSON.parse(s);
  function valid(v: unknown, r: unknown): boolean {
    if (Array.isArray(r))
      return (
        Array.isArray(v) &&
        r.length === v.length &&
        r.every((x, i) => valid(v[i], x))
      );
    if (r && typeof r === "object")
      return (
        !!v &&
        typeof v === "object" &&
        Object.entries(r).every(([k, x]) =>
          valid((v as Record<string, unknown>)[k], x),
        )
      );
    return (
      typeof v === typeof r && (typeof v !== "number" || Number.isFinite(v))
    );
  }
  if (
    !valid(d, initial()) ||
    d.version !== map.version ||
    d.out.w < 1 ||
    d.out.h < 1 ||
    d.cam.zoom <= 0 ||
    d.cam.fov < 1 ||
    d.cam.fov >= 179 ||
    Object.values(d.face).some((x) => !Number.isFinite(x)) ||
    (d.bg.image && !/^data:image\/(png|jpeg|webp);base64,/.test(d.bg.image))
  )
    throw Error("场景格式或模型版本不匹配");
  checkPose(d.pose, map);
  return d;
}
export const distance = (c: Doc["cam"]) =>
  new Vector3(...c.pos).distanceTo(new Vector3(...c.target));
export type PresetTarget = {
  kind: keyof Library;
  name: string;
  action: "save" | "remove" | "replace";
};
export const uiDefaults = {
  dialog: "",
  feedback: "",
  presetReview: null as PresetTarget | null,
  selected: "",
  gizmo: false,
  mode: "FK",
  space: "local" as "local" | "world",
  grid: false,
  thirds: false,
  safe: false,
  wire: false,
  auto: false,
  follow: false,
  speed: 1,
  clip: "",
  tab: "姿势",
  panel: "姿势",
  status: "加载模型中",
  fps: 0,
  calls: 0,
  tris: 0,
  busy: false,
};
type UI = typeof uiDefaults;
type Store = { doc: Doc; ui: UI; past: Doc[]; future: Doc[]; lib: Library };
function readCache() {
  try {
    return JSON.parse(localStorage.getItem("yuzu.lib") || "null");
  } catch {
    return null;
  }
}
export const useStudio = create<Store>(() => ({
  doc: initial(),
  ui: uiDefaults,
  past: [],
  future: [],
  lib: readCache() || { pose: {}, face: {}, light: {}, cam: {} },
}));
export const state = useStudio.getState;
const put = useStudio.setState;
export const ui = (p: Partial<UI>) => put({ ui: { ...state().ui, ...p } });
let drag: Doc | undefined;
export function begin() {
  drag ??= state().doc;
}
export function end() {
  if (drag && drag !== state().doc)
    put({ past: [...state().past.slice(-59), drag], future: [] });
  drag = undefined;
}
export function edit(p: Partial<Doc>) {
  const { doc, past } = state();
  put({
    doc: { ...doc, ...p },
    ...(!drag && { past: [...past.slice(-59), doc], future: [] }),
  });
}
export function undo(redo = false) {
  end();
  const { past, future, doc } = state();
  if (redo && future.length)
    put({ past: [...past, doc], doc: future[0], future: future.slice(1) });
  if (!redo && past.length)
    put({
      past: past.slice(0, -1),
      doc: past[past.length - 1],
      future: [doc, ...future],
    });
}
export function library(lib: Library) {
  localStorage.setItem("yuzu.lib", JSON.stringify(lib));
  put({ lib });
}
export function recover(map: MapFile) {
  try {
    const s = localStorage.getItem("yuzu.session");
    put({ doc: s ? decode(s, map) : { ...initial(), version: map.version } });
  } catch {
    ui({ status: "存档不兼容，已用默认场景" });
  }
}
let timer = 0;
useStudio.subscribe((s, p) => {
  if (s.doc !== p.doc) {
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      try {
        localStorage.setItem("yuzu.session", JSON.stringify(s.doc));
      } catch {
        ui({ status: "本地空间不足，请保存场景文件" });
      }
    }, 250);
  }
});
