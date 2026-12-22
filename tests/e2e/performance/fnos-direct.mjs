// Opt-in benchmark. Pass the executable explicitly. Never reuse a library.
import { client, server, password } from "../support/api.mjs";
import {
  mkdtemp,
  mkdir,
  rm,
  writeFile,
  readFile,
  stat,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import { hash } from "node:crypto";
const [binary, ...selected] = process.argv.slice(2);
assert(binary);
const root = await mkdtemp(join(tmpdir(), "yo-synthetic-"));
Object.assign(process.env, {
  YOCHACHA_FPK: "1",
  TRIM_APPDEST: root,
  TRIM_API_TOKEN: "",
  TRIM_DATA_ACCESSIBLE_PATHS: root,
});
async function io(pid) {
  if (process.platform !== "linux") return {};
  const data = await readFile("/proc/" + pid + "/io", "utf8");
  return Object.fromEntries(
    [...data.matchAll(/^(rchar|wchar|read_bytes|write_bytes): (\d+)/gm)].map(
      (m) => [m[1], +m[2]],
    ),
  );
}
async function run(name, n, format, encrypted, maxWidth, original) {
  const s = await server(0, resolve(binary));
  let db;
  try {
    const a = client(s.base),
      user = { username: "admin", password: password() };
    await a("setup", { ...user, locale: "zh-CN", encrypted });
    await a("sessions", user);
    if (encrypted) {
      const { recovery } = await a("vault/setup", user);
      await a("vault/verify-recovery", { recovery });
    }
    const source = (await a("fnos/roots")).items[0].source;
    const scan = await a("fnos/scans", { items: [{ ...source, path: name }] });
    assert.equal(scan.total, n);
    db = new DatabaseSync(join(s.data, "library.sqlite"), { readOnly: true });
    db.exec("pragma busy_timeout=3000");
    const snapshot =
      db.prepare(`SELECT (SELECT count(*) FROM assets WHERE visible=1) visible,
 (SELECT coalesce(sum(size),0) FROM variants WHERE purpose='source') original,
 (SELECT coalesce(sum(size),0) FROM variants WHERE purpose='candidate') candidate,
 (SELECT count(*) FROM jobs WHERE state IN ('failed','waiting')) failed,
 (SELECT count(*) FROM fnos_tasks WHERE state IN ('partial','waiting','cancelled')) interrupted`);
    const before = await io(s.pid),
      start = performance.now();
    await a("fnos/imports", {
      request: scan.id,
      scan: scan.id,
      order: Array.from({ length: n }, (_, i) => i),
      processing: {
        image: { format: original ? "original" : format, maxWidth },
      },
      destinations: [{ folder: name, group: "new:synthetic" }],
    });
    let first,
      peakSource = 0,
      peakUnpublished = 0,
      rssKiB = 0,
      step = 0;
    while (true) {
      const r = snapshot.get();
      if (r.failed || r.interrupted || performance.now() - start > 900000)
        throw Error(
          JSON.stringify(
            db
              .prepare(
                "select reason from fnos_items where reason is not null limit 3",
              )
              .all(),
          ) +
            JSON.stringify(
              db
                .prepare(
                  "select error from jobs where error is not null limit 3",
                )
                .all(),
            ),
        );
      if (r.visible && !first) first = Math.round(performance.now() - start);
      peakSource = Math.max(peakSource, r.original);
      peakUnpublished = Math.max(peakUnpublished, r.original + r.candidate);
      if (process.platform === "linux")
        rssKiB = Math.max(
          rssKiB,
          +/VmHWM:\s+(\d+)/.exec(
            await readFile("/proc/" + s.pid + "/status", "utf8"),
          )[1],
        );
      else if (step++ % 5 === 0)
        rssKiB = Math.max(
          rssKiB,
          +execFileSync("ps", ["-o", "rss=", "-p", String(s.pid)]),
        );
      if (r.visible === n) break;
      await sleep(n > 100 ? 100 : 20);
    }
    const ms = Math.round(performance.now() - start),
      delta = await io(s.pid);
    for (const k in delta) delta[k] -= before[k];
    const result = db
      .prepare(
        "SELECT count(*) n,sum(size) bytes,mime FROM variants WHERE purpose='main' AND verified=1 GROUP BY mime",
      )
      .all();
    assert.equal(result.length, 1);
    assert.equal(result[0].n, n);
    assert.equal(result[0].mime, "image/" + format);
    if (original) {
      const digests = db
        .prepare(
          "SELECT hex(i.digest) digest FROM variants v JOIN integrity i ON i.id=v.id WHERE v.purpose='main'",
        )
        .all();
      assert.equal(digests.length, n);
      for (const item of digests)
        assert.equal(item.digest, hash("sha256", original).toUpperCase());
    }
    assert.equal(
      db
        .prepare(
          "SELECT count(*) n FROM fnos_items WHERE submitted<>1 OR path<>'' OR root<>'' OR stamp<>''",
        )
        .get().n,
      0,
    );
    assert.equal(
      db
        .prepare(
          "SELECT count(*) n FROM collection_items JOIN fnos_items USING(asset) WHERE original_position=ordinal",
        )
        .get().n,
      n,
    );
    console.log(
      JSON.stringify({
        binary,
        name,
        encrypted,
        n,
        ms,
        first,
        rate: +((n * 1000) / ms).toFixed(3),
        peakSource,
        peakUnpublished,
        rssKiB,
        ...delta,
        result,
      }),
    );
  } finally {
    db?.close();
    await s.close();
  }
}
try {
  for (const [name, size, n, format, width] of [
    ["large", "9000x6000", 1, "webp", 1600],
    ["webp", "2048x1536", 3, "webp"],
    ["avif", "2048x1536", 2, "avif"],
    ["keep-webp", "2048x1536", 2, "webp"],
    ["keep-avif", "2048x1536", 2, "avif"],
    ["bulk", "32x32", 5001, "webp"],
  ]) {
    if (selected.length && !selected.includes(name)) continue;
    const dir = join(root, name);
    await mkdir(dir);
    const keep = name.startsWith("keep-");
    const suffix = keep ? "." + format : ".jpg";
    const sample = join(root, "sample" + suffix);
    const jpeg = execFileSync(
      "ffmpeg",
      [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=s=" + size + ",noise=alls=12:all_seed=42",
        "-frames:v",
        "1",
        "-threads",
        "1",
        ...(keep
          ? format === "webp"
            ? ["-c:v", "libwebp", sample]
            : [
                "-c:v",
                "libsvtav1",
                "-preset",
                "10",
                "-svtav1-params",
                "lp=1",
                sample,
              ]
          : ["-q:v", "2", "-c:v", "mjpeg", "-f", "image2pipe", "pipe:1"]),
      ],
      { maxBuffer: 128 << 20 },
    );
    const bytes = keep ? await readFile(sample) : jpeg;
    console.log(
      JSON.stringify({
        name,
        bytes: bytes.length,
        sha256: hash("sha256", bytes),
      }),
    );
    for (let i = 0; i < n; i++)
      await writeFile(join(dir, i + suffix), bytes, { mode: 0o400 });
    for (const encrypted of [false, true])
      await run(name, n, format, encrypted, width, keep ? bytes : undefined);
    for (let i = 0; i < n; i++) {
      const file = join(dir, i + suffix);
      assert.equal((await stat(file)).size, bytes.length);
      assert((await readFile(file)).equals(bytes));
    }
  }
} finally {
  await rm(root, { recursive: true, force: true });
}
