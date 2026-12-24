// Opt-in, isolated loopback libraries. Pass two release binaries and a local
// baseline JPEG or a flat directory of JPEGs. Neither the source nor individual digests are logged.
import { client, server, password } from "../support/api.mjs";
import {
  copyFile,
  mkdtemp,
  mkdir,
  rm,
  readFile,
  readdir,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import { hash } from "node:crypto";

const [source, ...binaries] = process.argv.slice(2);
assert(source && binaries.length);
// YO_BENCH_SIZE=6 runs just the large images. Larger batches mix in
// deterministic generated fixtures and exercise the 32-image commit boundary.
// Exclude ordinary uploads and fnOS scan from timing. Verify main bytes after
// playback decryption as well as stored dimensions and integrity of previews.
const folder = (await stat(source)).isDirectory();
const inputs = folder
  ? (await readdir(source, { withFileTypes: true }))
      .filter((f) => f.isFile() && /\.jpe?g$/i.test(f.name))
      .map((f) => join(source, f.name))
      .sort()
  : undefined;
const count = inputs?.length ?? Number(process.env.YO_BENCH_SIZE ?? 36);
const allLarge = process.env.YO_BENCH_ALL_LARGE === "1";
assert(Number.isInteger(count) && count > 0);
const root = await mkdtemp(join(tmpdir(), "yo-webp-"));
Object.assign(process.env, {
  YOCHACHA_FPK: "1",
  TRIM_APPDEST: root,
  TRIM_API_TOKEN: "",
  TRIM_DATA_ACCESSIBLE_PATHS: root,
});
async function run(binary, files, direct, encrypted) {
  const s = await server(0, resolve(binary));
  let db;
  try {
    const a = client(s.base),
      user = { username: "owner", password: password() };
    await a("setup", { ...user, locale: "en-US", encrypted });
    await a("sessions", user);
    if (encrypted)
      await a("vault/verify-recovery", await a("vault/setup", user));
    await a(
      "admin/settings",
      { encrypted, hours: 24, performance: "fast" },
      "PATCH",
    );
    db = new DatabaseSync(join(s.data, "library.sqlite"), { readOnly: true });
    db.exec("pragma busy_timeout=3000");
    const check = db.prepare(
      "SELECT (SELECT count(*) FROM variants WHERE purpose='main' AND verified=1 AND mime='image/webp') n,(SELECT count(*) FROM jobs WHERE state IN ('failed','waiting') OR (state='done' AND (notice IS NOT NULL OR outcome!='transcoded'))) failed,(SELECT count(*) FROM fnos_tasks WHERE state IN ('partial','waiting','cancelled','blocked')) interrupted",
    );
    const n = files.length,
      processing = { image: { format: "webp" } };
    let begin,
      scanMs = 0;
    if (direct) {
      const rootRef = (await a("fnos/roots")).items[0].source;
      const scanStart = performance.now();
      const scan = await a("fnos/scans", {
        items: [{ ...rootRef, path: "batch" }],
      });
      scanMs = performance.now() - scanStart;
      assert.equal(scan.total, n);
      begin = () =>
        a("fnos/imports", {
          request: scan.id,
          scan: scan.id,
          order: files.map((_, i) => i),
          processing,
          destinations: [{ folder: "batch", group: "new:test" }],
        });
    } else {
      const b = await a("imports", {
        request: password(),
        items: files.map((_, i) => ({
          name: i + ".jpg",
          kind: "image",
          group: "new:test",
        })),
        processing,
      });
      for (const [i, id] of b.items.entries())
        await a(
          "imports/" + b.id + "/items/" + id,
          await readFile(files[i]),
          "PUT",
        );
      begin = () => a("imports/" + b.id + "/commit", {});
    }
    let rss = 0,
      encoding,
      waiting,
      maxCpu,
      nextSample = 0,
      previousEncoding = 0,
      codecMs = 0;
    const gallery = [],
      start = performance.now(),
      timeout = Math.max(900000, n * 60000);
    let last = start;
    // Approximate the area under the sampled concurrency curve, including
    // the partial intervals before the first sample and after the last.
    function observe(now, active) {
      codecMs += ((previousEncoding + active) * (now - last)) / 2;
      previousEncoding = active;
      last = now;
    }
    await begin();
    while (true) {
      const r = check.get();
      assert(
        !r.failed && !r.interrupted && performance.now() - start < timeout,
        JSON.stringify(r),
      );
      if (r.n === n) break;
      rss = Math.max(
        rss,
        Number(execFileSync("ps", ["-o", "rss=", "-p", String(s.pid)])),
      );
      const activity = (await a("jobs?grouped=true")).activity;
      if (activity?.encoding != null) {
        const now = performance.now();
        observe(now, activity.encoding);
        encoding = Math.max(encoding ?? 0, activity.encoding);
        waiting = Math.max(waiting ?? 0, activity.waitingResources);
        assert(
          activity.encoding + activity.waitingResources <= activity.running,
        );
        if (performance.now() >= nextSample) {
          const sample = await a("admin/resources");
          if (sample.cpu != null) maxCpu = Math.max(maxCpu ?? 0, sample.cpu);
          if (process.env.YO_BENCH_TRACE === "1")
            console.error(
              JSON.stringify({ elapsed: Math.round(now - start), ...sample }),
            );
          nextSample =
            performance.now() +
            (process.env.YO_BENCH_TRACE === "1" ? 1000 : 3000);
        }
      }
      const t = performance.now();
      await a("gallery?view=assets");
      gallery.push(performance.now() - t);
      await sleep(150);
    }
    const end = performance.now();
    observe(end, 0);
    const ms = Math.max(1, Math.round(end - start));
    const rows = db
      .prepare(
        `SELECT a.id, a.width, a.height,
          (SELECT hex(digest) FROM variants v JOIN integrity USING(id) WHERE v.asset=a.id AND purpose='thumb') thumb,
          (SELECT hex(digest) FROM variants v JOIN integrity USING(id) WHERE v.asset=a.id AND purpose='reader960') reader
        FROM collection_items c JOIN assets a ON c.asset=a.id WHERE a.visible=1 ORDER BY c.original_position`,
      )
      .all();
    assert.equal(rows.length, n);
    const outputs = [];
    for (const { id, width, height, thumb, reader } of rows) {
      assert(thumb && width > 0 && height > 0);
      const p = "assets/" + id;
      const main = await a(p + "/playback");
      outputs.push({
        width,
        height,
        thumb,
        reader,
        main: hash("sha256", await a(p + "/variants/" + main.id)),
      });
    }
    console.log(
      JSON.stringify({
        binary,
        direct,
        encrypted,
        n,
        ms,
        scanMs: Math.round(scanMs),
        perMinute: +((60000 * n) / ms).toFixed(2),
        averageEncoding:
          encoding == null ? undefined : +(codecMs / (end - start)).toFixed(2),
        peakMiB: Math.round(rss / 1024),
        encoding,
        waiting,
        maxCpu,
        galleryP95: gallery.length
          ? Math.round(
              gallery.sort((a, b) => a - b)[
                Math.ceil(gallery.length * 0.95) - 1
              ],
            )
          : null,
        digest: hash("sha256", JSON.stringify(outputs)),
      }),
    );
    return outputs;
  } finally {
    db?.close();
    await s.close();
  }
}
try {
  const dir = join(root, "batch");
  await mkdir(dir);
  const files = [];
  for (let i = 0; i < count; i++) {
    const file = join(
      dir,
      String(i).padStart(String(count).length, "0") + ".jpg",
    );
    if (inputs) await copyFile(inputs[i], file);
    else if (allLarge || i < 6) await copyFile(source, file);
    else
      await writeFile(
        file,
        execFileSync(
          "ffmpeg",
          [
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=s=" +
              (i % 2 ? "1280x960" : "2048x1536") +
              ",noise=alls=12:all_seed=" +
              i,
            "-frames:v",
            "1",
            "-threads",
            "1",
            "-q:v",
            "2",
            "-c:v",
            "mjpeg",
            "-f",
            "image2pipe",
            "pipe:1",
          ],
          { maxBuffer: 10 << 20 },
        ),
      );
    files.push(file);
  }
  for (const direct of process.env.YO_BENCH_DIRECT_ONLY === "1"
    ? [true]
    : [true, false])
    for (const encrypted of process.env.YO_BENCH_ENCRYPTED_ONLY === "1"
      ? [true]
      : [false, true]) {
      let expected;
      for (const binary of binaries) {
        const found = await run(binary, files, direct, encrypted);
        if (expected) {
          for (const [index, item] of found.entries()) {
            const other = expected[index];
            assert(
              item.width === other.width &&
                item.height === other.height &&
                item.thumb === other.thumb &&
                item.reader === other.reader &&
                item.main === other.main,
              "Unexpected output at position " + index,
            );
          }
        } else expected = found;
      }
    }
} finally {
  await rm(root, { recursive: true, force: true });
}
