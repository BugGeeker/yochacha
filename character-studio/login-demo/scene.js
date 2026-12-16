import * as T from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { Character } from "../src/Character";
import { initial, preset } from "../src/store";
import { paintSky, foreground } from "./sky.js";

const size = Number(new URLSearchParams(location.search).get("size")),
  out = document.createElement("canvas");
out.width = out.height = size;
const g = out.getContext("2d", { alpha: false });
g.scale(size / 1000, size / 1000);
g.imageSmoothingQuality = "high";
const renderer = new T.WebGLRenderer({
  alpha: true,
  antialias: true,
  preserveDrawingBuffer: true,
});
renderer.setSize(size * 1.5, size * 1.5);
const camera = new T.OrthographicCamera(-2.83, 2.83, 2.83, -2.83, 0.02, 40);
camera.position.set(2.18, 4.56, 11);
camera.lookAt(0, 1.54, 0);
const scene = new T.Scene(),
  tau = Math.PI * 2,
  sin = Math.sin,
  cos = Math.cos;
const ease = (x) => {
  x = Math.min(1, Math.max(0, x));
  return x * x * (3 - 2 * x);
};
const windowed = (x, a, b, c, d) =>
  ease((x - a) / (b - a)) * (1 - ease((x - c) / (d - c)));
async function init() {
  const [model, map] = await Promise.all([
    new GLTFLoader().loadAsync("/models/character.glb"),
    fetch("/models/character.json").then((r) => r.json()),
  ]);
  const fox = new Character(model, map);
  scene.add(model.scene);
  const sit = preset(map.poses["坐在匣边"]),
    wave = preset(map.poses["挥手招呼"]);
  const settings = initial();
  settings.light = {
    ...settings.light,
    rim: 0.48,
    fill: 0.4,
    az: -44,
    alt: 53,
    color: "#ffe9cd",
    fillColor: "#d2b9ff",
    rimColor: "#ffdaae",
  };
  settings.mat = {
    ...settings.mat,
    face: 0.27,
    outline: 1.27,
    shade: "#ae93e4",
  };
  window.drawFrame = (f) => {
    const time = f / 24,
      w = (tau * f) / 144;
    const lift = windowed(time, 0.55, 1.46, 3.15, 4.1);
    const nudge = windowed(time, 1.35, 1.64, 1.72, 2.02);
    const wiggle =
      sin((time - 1.4) * tau * 1.31) * windowed(time, 1.22, 1.67, 2.83, 3.25);
    const swing = sin(w * 2 - 0.8);
    const bounce = 7 * sin(w - 0.55);
    const wink = windowed(time, 1.65, 1.83, 2.3, 2.5);
    const blink = windowed(time, 4.77, 4.87, 4.91, 5.04);
    const ear =
      windowed(time, 4, 4.23, 4.25, 4.58) -
      0.5 * windowed(time, 4.26, 4.53, 4.55, 4.8);
    const pose = preset({
      Chest: [1.5 * swing, 0, 0],
      Head: [
        -4.8 - 3.2 * lift + 1.8 * sin(w * 2 + 0.3),
        5 - 5 * lift + 4 * sin(w - 0.33),
        -4 + 11 * lift + 2 * sin(2 * w + 0.3),
      ],
      "Ear.L": [0, 0, -3 * swing + 13 * ear],
      "Ear.R": [0, 0, 3 * swing - 4 * lift],
      Tail: [4 * sin(w), 6 * sin(w - 0.4), 9 * sin(w - 0.3)],
      Tip: [6 * sin(w - 0.9), 2, 9 * sin(w - 0.73)],
      Curl: [2, 0, 6 * sin(2 * w - 0.4) + 6 * nudge],
      "Lock.L": [1, 0, 2 * sin(2 * w - 0.5)],
      "Lock.R": [-1, 0, -2 * sin(2 * w - 0.8)],
      "UpperArm.R": [-23, 0, -7 - 3 * sin(w)],
      "LowerArm.R": [-32, -9, -6 - 3 * sin(w)],
      "UpperLeg.L": [-72, 0, 0],
      "UpperLeg.R": [-72, 0, 0],
      "LowerLeg.L": [59 + 10 * cos(2 * w), -6, 0],
      "LowerLeg.R": [59 - 10 * cos(2 * w), 5, 0],
      "Foot.L": [8 + 4 * cos(2 * w - 0.4), 0, 0],
      "Foot.R": [8 - 4 * cos(2 * w - 0.4), 0, 0],
      lift: sit.lift + 0.027 * swing + 0.035 * nudge,
    });
    const hello = preset({
      "Hand.L": [10, 0, -18 + 20 * wiggle],
      "LowerArm.L": [-8, -14, 67 + 12 * wiggle],
    });
    for (const k of ["UpperArm.L", "LowerArm.L", "Hand.L"])
      pose.rot[k] = new T.Quaternion(...(sit.rot[k] || [0, 0, 0, 1]))
        .slerp(new T.Quaternion(...(hello.rot[k] || wave.rot[k])), lift)
        .toArray();
    const face = {
      Grin: 0.44 + 0.48 * lift,
      Open: lift * (0.62 + 0.12 * wiggle),
      Blush: 0.22 + 0.55 * lift,
      WinkLeft: blink,
      WinkRight: Math.max(blink, wink),
      LookLeft: 0.12 * (1 - lift),
    };
    fox.apply({ ...settings, pose, face });
    renderer.render(scene, camera);
    paintSky(g, w, bounce);
    g.save();
    g.drawImage(renderer.domElement, -35, bounce, 1000, 1000);
    g.restore();
    foreground(g, w, bounce);
    return out.toDataURL("image/png");
  };
}
init().catch(console.error);
