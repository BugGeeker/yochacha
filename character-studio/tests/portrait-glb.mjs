import { chromium } from "playwright";
import fs from "node:fs";
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage();
  page.on("pageerror", console.error);
  await page.goto("http://127.0.0.1:5198/");
  await page.getByText("模型就绪", { exact: false }).waitFor();
  const frames = await page.evaluate(async () => {
    const threePath = performance
      .getEntriesByType("resource")
      .find((v) => v.name.includes("/three.js?")).name;
    const loaderPath = performance
      .getEntriesByType("resource")
      .find((v) => v.name.includes("loaders_GLTFLoader")).name;
    const T = await import(threePath),
      { GLTFLoader } = await import(loaderPath);
    const { Character } = await import("/src/Character.ts");
    const { initial, preset } = await import("/src/store.ts");
    const map = await fetch("/models/character.json").then((r) => r.json());
    const gltf = await new GLTFLoader().loadAsync("/models/character.glb");
    const fox = new Character(gltf, map),
      scene = new T.Scene();
    scene.add(gltf.scene);
    scene.background = new T.Color("#e6e2f6");
    const renderer = new T.WebGLRenderer({
      antialias: true,
      preserveDrawingBuffer: true,
    });
    renderer.setSize(720, 720);
    const results = {};
    for (const [
      name,
      dx,
      depth,
      z,
      size,
      a,
      face,
      elevation = 0,
      roll = 0,
      pose = "自然站立",
    ] of [
      ["backhand", 167, -22, 521, 92, 0, {}, 0.01],
      ["cuffside", 155, -25, 516, 128, 88, {}, 0.01],
      ["print", -168, -20, 523, 72, 170, {}, -0.34, -145],
      ["wavehand", 193, -54, 328, 107, 3, {}, 0.02, 0, "挥手招呼"],
      ["pairhands", 0, -145, 419, 237, 0, {}, 0.02, 0, "收好照片"],
      ["face", 0, 0, 219, 506, 0, {}],
      ["beauty", 0, -98, 249, 358, 0, {}],
      ["cheek", 0, -98, 252, 329, 32, {}],
      ["laugh", 0, -144, 302, 115, 0, map.faces.Laugh],
      ["talk", 0, -135, 283, 204, 25, map.faces.E],
      ["profile", 0, 0, 227, 399, 90, {}],
      ["nape", 0, 0, 219, 506, 180, {}],
      ["temple", 0, -50, 227, 345, 74, {}],
      ["eye", -54, -130, 264, 117, 0, {}],
      ["grin", 0, -140, 270, 275, 0, map.faces.Laugh],
      ["round", 0, -140, 310, 92, 0, map.faces.Surprised],
      ["half", 0, -116, 264, 290, 12, { WinkLeft: 0.55, WinkRight: 0.55 }],
      ["wide", 0, -116, 264, 300, 0, map.faces.Surprised],
      ["mouth", 0, -151, 303, 91, 37, map.faces.Laugh],
      ["blink", 0, -116, 264, 300, 0, map.faces.Blink],
    ]) {
      const r = size / 400,
        cam = new T.OrthographicCamera(-r, r, r, -r, 0.02, 40);
      const target = new T.Vector3(dx / 200, (720 - z) / 200, -depth / 200);
      cam.position
        .copy(target)
        .add(
          new T.Vector3(
            10 * Math.sin((a * Math.PI) / 180),
            elevation * 10,
            10 * Math.cos((a * Math.PI) / 180),
          ),
        );
      cam.lookAt(target);
      cam.rotateZ((roll * Math.PI) / 180);
      fox.apply({ ...initial(), face, pose: preset(map.poses[pose]) });
      renderer.render(scene, cam);
      results[name] = renderer.domElement.toDataURL().split(",")[1];
    }
    renderer.dispose();
    return results;
  });
  fs.mkdirSync("previews/refine/glb", { recursive: true });
  for (const [key, data] of Object.entries(frames))
    fs.writeFileSync(
      "previews/refine/glb/" + key + ".png",
      Buffer.from(data, "base64"),
    );
  console.log(Object.keys(frames));
} finally {
  await browser.close();
}
