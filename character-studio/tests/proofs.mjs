import fs from "node:fs";
import { PNG } from "pngjs";
const map = JSON.parse(fs.readFileSync("public/models/character.json", "utf8"));
function sheet(files, name) {
  const frames = files.map((n) =>
    PNG.sync.read(fs.readFileSync("previews/" + n + ".png")),
  );
  const { width: w, height: h } = frames[0];
  const composite = new PNG({ width: 4 * w, height: 4 * h });
  frames.forEach((f, i) =>
    PNG.bitblt(f, composite, 0, 0, w, h, (i % 4) * w, Math.floor(i / 4) * h),
  );
  fs.writeFileSync("previews/" + name + ".png", PNG.sync.write(composite));
}
sheet(
  Array.from({ length: 16 }, (_, i) => "pose" + String(i).padStart(2, "0")),
  "rig2",
);
sheet(Object.keys(map.faces).slice(0, 16), "faces2");
