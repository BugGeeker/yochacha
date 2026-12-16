// Artwork is authored on a 1000-unit square. All motion is periodic in w.
const pi = Math.PI,
  tau = pi * 2,
  { cos, sin } = Math;
let g,
  seed = 816,
  sky,
  front,
  bank,
  photos = [];
function r() {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 4294967296;
}
function layer(fn, size = 1600) {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const prev = g;
  g = c.getContext("2d", { willReadFrequently: true });
  g.scale(size / 1000, size / 1000);
  fn();
  g = prev;
  return c;
}
function disk(x, y, a, b, col) {
  g.beginPath();
  g.ellipse(x, y, a, b, 0, 0, tau);
  g.fillStyle = col;
  g.fill();
}
function box(x, y, a, b, col) {
  g.fillStyle = col;
  g.fillRect(x, y, a, b);
}
function path(d, col, stroke, width = 1) {
  const p = new Path2D(d);
  if (col) {
    g.fillStyle = col;
    g.fill(p);
  }
  if (stroke) {
    g.strokeStyle = stroke;
    g.lineWidth = width;
    g.stroke(p);
  }
  return p;
}
const stops = (gradient, list) => {
  list.forEach((c, i) => gradient.addColorStop(i / (list.length - 1), c));
  return gradient;
};
function ramp(y, a, ...cols) {
  return stops(g.createLinearGradient(0, y, 0, a), cols);
}
function glow(x, y, w, h, color, alpha = 1) {
  g.save();
  g.translate(x, y);
  g.scale(w, h);
  g.globalAlpha *= alpha;
  const c = g.createRadialGradient(0, 0, 0, 0, 0, 1);
  c.addColorStop(0, color);
  c.addColorStop(0.48, color + "60");
  c.addColorStop(1, color + "00");
  box(-1, -1, 2, 2, c);
  g.restore();
}
function sparkle(x, y, n, col = "#fff6c4", angle = 0) {
  g.save();
  g.translate(x, y);
  g.rotate(angle);
  g.scale(n, n);
  path(
    "M0 -1 C.09 -.24 .17 -.09 .72 0 C.17 .09 .09 .24 0 1 C-.09 .24 -.17 .09 -.72 0 C-.17 -.09 -.09 -.24 0 -1",
    col,
  );
  g.restore();
}
function moon(x, y) {
  g.save();
  g.translate(x, y);
  glow(0, 0, 226, 226, "#f6ac94", 0.22);
  glow(0, 0, 96, 96, "#ffe18a", 0.42);
  g.rotate(-0.3);
  g.shadowColor = "#ffbf65";
  g.shadowBlur = 30;
  path(
    "M 18 -57 A 61 61 0 1 0 55 29 C 6 46 -40 -16 18 -57",
    ramp(-60, 65, "#fffad4", "#ffe29c", "#ffbb70"),
    "#fff6c8",
    1.6,
  );
  g.shadowBlur = 0;
  path("M -47 -35 Q -78 22 -16 57 Q -83 31 -47 -35", "#fff8cf");
  g.restore();
  sparkle(x + 23, y - 19, 14);
  sparkle(x + 37, y - 34, 5);
}
function scatter() {
  box(
    0,
    0,
    1000,
    1000,
    ramp(
      0,
      770,
      "#100f2c",
      "#20205b",
      "#474493",
      "#8570bd",
      "#eba4bf",
      "#ffd39e",
    ),
  );
  glow(790, 360, 624, 480, "#624bdb", 0.37);
  glow(85, 612, 530, 344, "#ff978a", 0.49);
  glow(754, 545, 660, 245, "#f291c8", 0.24);
  g.save();
  g.globalCompositeOperation = "screen";
  for (let i = 0; i < 390; i++) {
    let x = r() * 1200 - 100,
      y = 453 - 0.46 * x + (r() + r() + r() - 1.5) * 126;
    glow(
      x,
      y,
      r() * 110 + 10,
      r() * 62 + 8,
      i % 2 ? "#606de9" : "#b185e8",
      r() * 0.064,
    );
  }
  for (let i = 0; i < 2900; i++) {
    const x = r() * 1000,
      y = i < 1290 ? 453 - 0.46 * x + (r() + r() - 1) * 176 : r() * 620;
    const t = 0.2 + r() ** 6 * 1.54;
    g.globalAlpha = 0.15 + r() * 0.8;
    if (t > 1.4) glow(x, y, 6, 6, "#abaaff", 0.55);
    disk(x, y, t, t, ["#a7c8ff", "#fff6e1", "#ffcee8"][i % 3]);
  }
  g.restore();
  for (const [x, y, to, h] of [
    [-10, 309, 445, 5],
    [691, 56, 1063, 170],
    [-5, 410, 258, 88],
  ]) {
    g.save();
    g.globalAlpha = 0.23;
    path(
      "M" +
        x +
        " " +
        y +
        " Q " +
        ((to + x) / 2 - 40) +
        " " +
        (h - 100) +
        " " +
        to +
        " " +
        h,
      null,
      "#d5b5ff",
      0.78,
    );
    g.restore();
  }
  moon(191, 191);
  // A soft, distant horizon behind the banks of cloud.
  for (let i = 0; i < 24; i++) {
    const x = r() * 1000,
      y = 490 + r() * 142;
    glow(x, y, r() * 210 + 32, 1 + r() * 3, "#ffdbbc", 0.22);
  }
}
function cloud(x, y, scale, colors, flipped = false) {
  g.save();
  g.translate(x, y);
  g.scale(flipped ? -scale : scale, scale);
  const shape =
    "M-274 67 C-258 25 -232 21 -208 26 C-208 2 -178 -17 -154 -10 C-146 -39 -114 -60 -78 -53 C-47 -115 47 -109 68 -49 C88 -60 130 -42 135 -13 C163 -24 195 -5 196 21 C260 18 283 62 289 96 L282 238 L-292 238Z";
  const clip = path(shape, ramp(-100, 99, ...colors));
  g.clip(clip);
  glow(-62, -74, 144, 93, colors[0], 0.85);
  path(
    "M-295 69 Q-252 14 -198 44 Q-207 4 -154 9 Q-160 -5 -135 -14 Q-123 -48 -68 -35 C-27 -86 10 -51 17 -28 Q60 -35 73 -1 Q86 -21 123 3 Q175 -3 169 48 Q203 33 218 70 L325 69 L334 250 L-299 249Z",
    ramp(-55, 125, colors[1] + "9c", colors[2], colors[3]),
  );
  path(
    "M-287 124 Q-246 77 -206 75 Q-192 43 -143 52 Q-135 13 -78 22 Q-60 -20 -9 9 Q15 -4 60 38 Q137 -2 139 64 Q202 54 213 99 L355 144 L343 237 L-273 240Z",
    ramp(7, 125, colors[2] + "c0", colors[3]),
  );
  path(
    "M-81 -50 Q-50 -109 20 -90 Q-19 -99 -29 -86 Q-59 -84 -81 -50 M-201 15 Q-183 -10 -159 -7 Q-177 -7 -201 15",
    colors[0],
  );
  for (let i = 0; i < 11; i++) {
    let x = r() * 360 - 180,
      y = r() * 70 - 49;
    glow(x, y, 11 + r() * 39, r() * 2 + 0.5, colors[0], 0.19);
  }
  g.restore();
}
const distant = ["#fff0c5", "#ffccba", "#e8a7cc", "#9f80cc"];
const hazy = ["#ffdfc4", "#f4bbd4", "#b685ce", "#7461b3"];
const violet = ["#ebc6f9", "#b8a0e6", "#8877c8", "#524892"];
const deep = ["#b095ec", "#8170c6", "#514798", "#2c2964"];
const dusk = ["#746cc0", "#49448e", "#2a275d", "#17173c"];
function farClouds() {
  for (let i = 0; i < 11; i++)
    cloud(i * 106, 635 + 16 * sin(i * 1.4), 0.52 + r() * 0.55, distant, i % 2);
  cloud(-86, 537, 1.1, hazy);
  cloud(1040, 539, 1.24, hazy, true);
  cloud(188, 658, 1.12, hazy);
  cloud(842, 697, 1.35, hazy, true);
  cloud(-21, 654, 1.14, violet);
  cloud(1047, 641, 1.23, violet, true);
}
function seat() {
  cloud(732, 805, 1.27, violet, true);
  cloud(305, 811, 1.21, violet);
  cloud(464, 759, 1.42, ["#fff0d8", "#ffd9db", "#c9aaed", "#8876cc"]);
  glow(445, 697, 272, 90, "#fff1ce", 0.85);
  glow(468, 701, 208, 48, "#654492", 0.92);
  glow(471, 706, 176, 26, "#513378", 0.78);
}
function near() {
  cloud(-10, 774, 1.24, deep);
  cloud(1007, 780, 1.45, deep, true);
  cloud(719, 910, 1.34, deep, true);
  cloud(286, 916, 1.43, deep);
  cloud(1077, 878, 1.44, dusk, true);
  cloud(-92, 881, 1.61, dusk);
  cloud(493, 1039, 1.74, dusk, true);
  box(0, 875, 1000, 125, ramp(875, 1000, "#14133500", "#131330ac"));
}
function photo(kind) {
  g.save();
  g.translate(500, 500);
  g.fillStyle = "#fff4e8";
  g.beginPath();
  g.roundRect(-438, -492, 876, 984, 32);
  g.fill();
  g.beginPath();
  g.roundRect(-391, -443, 782, 758, 7);
  g.clip();
  if (kind === 0) {
    box(
      -420,
      -450,
      840,
      830,
      ramp(-450, 300, "#674ea1", "#d885ae", "#ffc893", "#fff6bd", "#f1978c"),
    );
    disk(125, -41, 115, 115, "#fff5c4");
    path(
      "M-410 134 L-180 -99 L40 100L121 39L239 117L412 0V340H-410Z",
      "#a1689c",
    );
    path("M-410 171 L-290 85 L-41 200 L191 97L405 187V340H-410Z", "#583c7b");
    for (let i = 0; i < 6; i++)
      path(
        "M" +
          (-160 + i * 41) +
          " " +
          (-237 + sin(i * 17) * 45) +
          "q 14 -8 24 2 q 7 -10 20 -9",
        null,
        "#573266",
        6,
      );
  } else {
    box(
      -420,
      -450,
      840,
      830,
      ramp(-442, 320, "#39367d", "#7564dc", "#e9b2d2", "#ffc68b"),
    );
    disk(-206, -236, 70, 70, "#ffeac8");
    for (let i = 0; i < 39; i++)
      disk(r() * 800 - 400, -r() * 420, 3, 3, "#fff5e1");
    path(
      "M-400 230 L-124 9 L42 -150 L101 -147 L390 147 L401 335H-401Z",
      "#7562b9",
    );
    path(
      "M-172 62 L42 -150 L101 -147 L263 22 L148 -37L160 7 L69 -57 L1 -4L12 -41Z",
      "#fff1ec",
    );
    path("M-408 250 Q-152 126 80 164 T410 109 L411 340H-414Z", "#4f488e");
    for (let i = 0; i < 18; i++) {
      let x = r() * 800 - 400,
        y = 110 + r() * 125;
      path("M" + x + " " + y + "l-61 150h20l-36 78h155l-39 -78h22Z", "#332c66");
    }
  }
  g.restore();
}
function print(index, x, y, n, a) {
  g.save();
  g.translate(x, y);
  g.rotate(a);
  g.shadowColor = "#24174860";
  g.shadowBlur = 30;
  g.shadowOffsetY = 12;
  g.drawImage(photos[index], -n / 2, -n / 2, n, n);
  g.restore();
}
export function paintSky(ctx, w, b) {
  g = ctx;
  if (!sky) {
    sky = layer(() => {
      scatter();
      farClouds();
    });
    bank = layer(seat);
    front = layer(near);
    photos = [layer(() => photo(0), 480), layer(() => photo(1), 480)];
  }
  g.drawImage(sky, 0, 0, 1000, 1000);
  for (const [x, y, s] of [
    [92, 218, 7],
    [294, 93, 9],
    [218, 332, 11],
    [413, 174, 5],
    [506, 93, 8],
    [659, 131, 6],
    [900, 144, 13],
    [798, 192, 8],
    [740, 346, 10],
    [888, 471, 6],
    [356, 169, 8],
    [113, 535, 5],
    [601, 252, 6],
  ]) {
    const size = s * (1 + 0.4 * sin(2 * w + x));
    glow(x, y, 3 * s, 3 * s, "#fac7ba", 0.4);
    sparkle(x, y, size);
  }
  const move = (w / tau + 0.66) % 1;
  if (move < 0.38) {
    const k = move / 0.38,
      x = 875 - 395 * k,
      y = 8 + 193 * k;
    g.save();
    g.globalAlpha = sin(pi * k) ** 2;
    const c = g.createLinearGradient(x, y, x + 161, y - 77);
    c.addColorStop(0, "#fff3bd");
    c.addColorStop(0.3, "#ffcdf9ac");
    c.addColorStop(1, "#ffa8ff00");
    path("M" + x + " " + y + "l161 -80 l1 4Z", c);
    sparkle(x, y, 7);
    glow(x, y, 20, 20, "#fff2a0", 0.79);
    g.restore();
  }
  print(0, 157 + 8 * sin(w), 422 + 14 * cos(w), 117, -0.28 + 0.06 * cos(w));
  print(1, 829 + 6 * cos(w), 316 + 13 * sin(w), 143, 0.22 + 0.049 * sin(w));
  g.drawImage(bank, 0, b, 1000, 1000);
}
function companion(w) {
  const x = 197 + 17 * cos(w + 0.24),
    y = 590 - 17 * sin(2 * w - 0.9) - 18 * cos(w + 0.24);
  g.save();
  g.translate(x, y);
  g.rotate(-0.18 + 0.19 * cos(2 * w));
  glow(0, 0, 104, 104, "#ffd481", 0.54);
  g.shadowColor = "#f9a458";
  g.shadowBlur = 17;
  path(
    "M-9 -37 Q1 -58 12 -35 L20 -19 L39 -15 Q60 -11 44 5 L29 19 L30 36 Q31 55 11 45 L-4 36 L-23 41 Q-45 48 -38 24 L-32 6 L-43 -9 Q-57 -27 -32 -26 L-17 -25 Z",
    ramp(-44, 46, "#fffbd2", "#ffd561", "#ff924c"),
    "#fff1b0",
    2.3,
  );
  g.shadowBlur = 0;
  path("M-5 -36 Q-1 -46 5 -38 L2 -26 Q-9 -16 -5 -36", "#fffce2");
  const blink = 1 - Math.pow(Math.max(0, cos(w - 2.83)), 195);
  for (let s of [-1, 1]) {
    disk(6 + 12 * s, 0, 3.15, 1 + 4.8 * blink, "#712f31");
    disk(6 + 12 * s, -2.25, 1.33, 1.36 * blink, "#fff9de");
    disk(5 + 19 * s, 8, 5.6, 3.2, "#ff9472");
  }
  g.lineCap = "round";
  path("M2 7 Q6 12 10 7", null, "#863d34", 1.8);
  g.restore();
  sparkle(x - 50, y - 30, 9 + 3 * sin(3 * w), "#fff9c3", 0.12);
  sparkle(x + 44, y + 44, 7 + 3 * cos(3 * w), "#fff9c3", 0.12);
}
export function foreground(ctx, w, b) {
  g = ctx;
  companion(w);
  g.drawImage(front, -12 + 10 * sin(w), 4 * cos(w), 1024, 1010);
  for (let k = 0; k < 61; k++) {
    let x = (k * 678.52) % 1031,
      y = 800 + sin(k * 715) * 125 + 12 * cos(w + k * 343);
    if (Math.abs(x - 490) < 202 && y < 828) continue;
    let a = 0.5 + 0.5 * sin(2 * w + k * 32);
    g.globalAlpha = a * 0.86;
    if (k % 5 === 3) glow(x, y, 11, 11, "#ffca93", 0.58);
    disk(
      x,
      y,
      1.85 * a + 0.4,
      1.85 * a + 0.4,
      k % 3 === 0 ? "#ffe895" : "#fff2ee",
    );
  }
  g.globalAlpha = 1;
  for (const [x, y, s] of [
    [279, 699, 7],
    [138, 761, 10],
    [754, 526, 13],
    [709, 743, 7],
    [813, 676, 9],
    [907, 795, 6],
    [331, 813, 7],
    [585, 828, 10],
  ]) {
    const yy = y + 7 * sin(w + x);
    glow(x, yy, s * 3, s * 3, "#ffb372", 0.36);
    sparkle(x, yy, s * (1 + 0.4 * cos(3 * w + y)), "#fff0ae", 0.15);
  }
}
