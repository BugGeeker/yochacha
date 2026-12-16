// Run explicitly, never against a library. All writes are confined to a fresh temporary tree.
import * as fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";

const count = Number(process.argv[2] ?? 10000);
const parent = process.argv[3] ?? os.tmpdir();
const layouts = ["flat", "ab", "abc", "ab/cd"];
if (!Number.isSafeInteger(count) || count < 1 || count > 10_000_000)
  throw Error("Expected 1..10000000 files per layout");
const disk = fs.statfsSync(parent);
if (disk.bavail * disk.bsize < count * 16384 + 1024 ** 3)
  throw Error("Insufficient free space");
const report = (data) => console.log(JSON.stringify(data));
report({
  date: new Date(),
  platform: os.platform(),
  arch: os.arch(),
  release: os.release(),
  node: process.version,
  filesystem: disk.type,
  blockSize: disk.bsize,
  count,
  bytesPerFile: 1,
});
function generator() {
  let x = 0x13579bdf;
  const next = () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return x >>> 0;
  };
  const word = () => next().toString(16).padStart(8, "0");
  return () => {
    const a = word(),
      b = word(),
      c = next(),
      d = word();
    return (
      a +
      b.slice(0, 4) +
      "4" +
      b.slice(5) +
      ((c & 0x3fffffff) + 0x80000000).toString(16) +
      d
    );
  };
}
const hist = new Uint32Array(65536);
const uuid = generator();
for (let i = 1; i <= 10000000; i++) {
  hist[parseInt(uuid().slice(0, 4), 16)]++;
  if (i === 3000000 || i === 10000000)
    for (const bits of [0, 8, 12, 16]) {
      const bins = new Uint32Array(1 << bits);
      hist.forEach((n, index) => (bins[index >>> (16 - bits)] += n));
      report({
        simulated: i,
        bits,
        mean: i / bins.length,
        max: bins.reduce((a, b) => Math.max(a, b)),
      });
    }
}
for (const layout of layouts) {
  const base = fs.mkdtempSync(path.join(parent, "yo-layout-"));
  const root = path.join(base, "objects");
  const dir = (name) =>
    layout === "flat"
      ? ""
      : layout === "ab/cd"
        ? name.slice(0, 2) + "/" + name.slice(2, 4) + "/"
        : name.slice(0, layout.length) + "/";
  const seconds = {};
  const time = (label, fn) => {
    const t = performance.now();
    const result = fn();
    seconds[label] = (performance.now() - t) / 1000;
    return result;
  };
  const prepared = new Set();
  function write(folder, name, action) {
    const sub = folder + "/" + dir(name);
    if (!prepared.has(sub)) {
      fs.mkdirSync(sub, { recursive: true });
      prepared.add(sub);
    }
    action(sub + name);
  }
  function walk(p, remove = false) {
    let files = 0;
    const fd = fs.opendirSync(p, { bufferSize: 512 });
    try {
      let entry;
      while ((entry = fd.readSync())) {
        const file = p + "/" + entry.name;
        if (entry.isDirectory()) files += walk(file, remove);
        else {
          if (remove) fs.unlinkSync(file);
          files++;
        }
      }
    } finally {
      fd.closeSync();
    }
    if (remove) fs.rmdirSync(p);
    return files;
  }
  try {
    const next = generator();
    const sample = [];
    const data = Buffer.of(1);
    time("create", () => {
      for (let i = 0; i < count; i++) {
        const name = next();
        if (i % Math.ceil(count / 10000) === 0) sample.push(name);
        write(root, name, (p) => fs.writeFileSync(p, data, { flag: "wx" }));
      }
    });
    const entries = time("listRoot", () => fs.readdirSync(root).length);
    if (time("walk", () => walk(root)) !== count) throw Error("Missing files");
    // Deterministically permute the sample, and report each run separately.
    for (let i = sample.length - 1; i > 0; i--) {
      const j = parseInt(sample[i].slice(-8), 16) % (i + 1);
      [sample[i], sample[j]] = [sample[j], sample[i]];
    }
    const src = (n) => root + "/" + dir(n) + n;
    const latency = {};
    for (let round = 1; round <= 3; round++)
      for (const op of ["stat", "openRead"]) {
        const values = sample
          .map((n) => {
            const p = src(n);
            const t = performance.now();
            if (op === "stat") fs.statSync(p);
            else fs.readFileSync(p);
            return (performance.now() - t) * 1000;
          })
          .sort((a, b) => a - b);
        latency[op + round] = [
          values[Math.floor(values.length * 0.5)],
          values[Math.floor(values.length * 0.95)],
        ];
      }
    time("snapshotSample", () =>
      sample.forEach((n) =>
        write(base + "/snapshot", n, (p) => fs.linkSync(src(n), p)),
      ),
    );
    time("restoreSample", () =>
      sample.forEach((n) =>
        write(base + "/restore", n, (p) =>
          fs.writeFileSync(p, data, { flag: "wx" }),
        ),
      ),
    );
    for (const folder of ["snapshot", "restore"])
      walk(base + "/" + folder, true);
    if (time("delete", () => walk(root, true)) !== count)
      throw Error("Incomplete deletion");
    report({
      layout,
      count,
      entries,
      sample: sample.length,
      seconds,
      latencyUsP50P95: latency,
      processPeakKiB: process.resourceUsage().maxRSS,
    });
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}
