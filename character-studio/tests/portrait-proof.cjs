// Matched concept crops, then unretouched Blender renders. Only crop and resample.
const { PNG } = require("pngjs");
const fs = require("node:fs");
const [name, width, rounds, ...views] = process.argv.slice(2);
const size = Number(width);
const read = (file) => PNG.sync.read(fs.readFileSync(file));
const root = "previews/refine";
const concept = read("blender/assets/concept.png");
const crops = {
  backhand: [427, 521, 92],
  cuffside: [758, 524, 128],
  print: [1312, 877, 118],
  beans: [1312, 877, 111],
  coat: [260, 478, 399],
  paw: [418, 507, 154],
  face: [260, 219, 506],
  profile: [746, 227, 399],
  nape: [1265, 219, 506],
  eyes: [260, 265, 277],
  eye: [942, 845, 116],
  smirk: [260, 299, 99],
  grin: [133, 895, 110],
  front: [260, 360, 780],
  half: [559, 894, 104],
  wide: [345, 895, 105],
  Sleepy: [767, 895, 107],
  temple: [701, 227, 345],
  laugh: [133, 909, 48],
};
const rows = ["concept", ...rounds.split(",")];
const image = new PNG({
  width: size * views.length,
  height: size * rows.length,
});
rows.forEach((round, r) =>
  views.forEach((v, c) => {
    const base = round === "concept";
    const file =
      round === "base"
        ? fs.existsSync(root + "/ref/" + v + ".png")
          ? "ref"
          : "12"
        : round;
    const input = base ? concept : read(root + "/" + file + "/" + v + ".png");
    const [cx, cy, span] = base
      ? crops[v]
      : [input.width / 2, input.height / 2, input.width];
    const steps = span > size ? 3 : 1;
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        const idx = ((r * size + y) * image.width + c * size + x) * 4;
        const sum = [0, 0, 0];
        for (let j = 0; j < steps; j++)
          for (let i = 0; i < steps; i++) {
            const u = Math.min(
              input.width - 1,
              Math.max(
                0,
                Math.floor(cx + ((x + (i + 0.5) / steps) / size - 0.5) * span),
              ),
            );
            const w = Math.min(
              input.height - 1,
              Math.max(
                0,
                Math.floor(cy + ((y + (j + 0.5) / steps) / size - 0.5) * span),
              ),
            );
            const src = 4 * (w * input.width + u);
            for (let k = 0; k < 3; k++) sum[k] += input.data[src + k];
          }
        for (let k = 0; k < 3; k++)
          image.data[idx + k] = Math.round(sum[k] / (steps * steps));
        image.data[idx + 3] = 255;
      }
  }),
);
fs.writeFileSync(root + "/" + name + ".png", PNG.sync.write(image));
