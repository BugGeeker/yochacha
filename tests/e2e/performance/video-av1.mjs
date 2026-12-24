// Run each release binary against the same unmodified local MP4 in a fresh encrypted library.
import { client, server, password } from "../support/api.mjs";
import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { constants } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { pipeline } from "node:stream/promises";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";

const [source, ...binaries] = process.argv.slice(2);
assert(source && binaries.length);
const root = await mkdtemp(join(tmpdir(), "yo-video-av1-"));
Object.assign(process.env, {
  YOCHACHA_FPK: "1",
  TRIM_APPDEST: root,
  TRIM_API_TOKEN: "",
  TRIM_DATA_ACCESSIBLE_PATHS: root,
});

function childMiB(pid) {
  const rows = execFileSync("ps", ["-axo", "ppid=,rss="], { encoding: "utf8" });
  let rss = 0;
  for (const row of rows.trim().split("\n")) {
    const [parent, kib] = row.trim().split(/\s+/).map(Number);
    if (parent === pid) rss += kib;
  }
  return Math.round(rss / 1024);
}

// Read through normal authenticated playback, outside the timing window.
// Do not buffer or write the unencrypted output to disk.
async function verify(a, row, input) {
  const r = await a(
    "assets/" + row.asset + "/variants/" + row.id,
    undefined,
    "GET",
    200,
    {},
    true,
  );
  const probe = spawn(
    "ffprobe",
    [
      "-v",
      "error",
      "-count_packets",
      "-show_entries",
      "stream=codec_name,width,height,nb_read_packets",
      "-of",
      "json",
      "pipe:0",
    ],
    { stdio: ["pipe", "pipe", "inherit"] },
  );
  const digest = createHash("sha256");
  let data = "";
  probe.stdout.on("data", (chunk) => {
    data += chunk;
  });
  const [[exit]] = await Promise.all([
    once(probe, "close"),
    pipeline(
      r.body,
      async function* (chunks) {
        for await (const chunk of chunks) {
          digest.update(chunk);
          yield chunk;
        }
      },
      probe.stdin,
    ),
  ]);
  assert.equal(exit, 0);
  const streams = JSON.parse(data).streams;
  assert.equal(streams.length, input.length);
  assert.equal(streams[0].codec_name, "av1");
  assert.equal(streams[0].width, row.width);
  assert.equal(streams[0].height, row.height);
  const video = input.find((s) => s.codec_type === "video");
  const rotated = video.side_data_list?.some((s) => s.rotation % 180);
  assert.equal(row.width, rotated ? video.height : video.width);
  assert.equal(row.height, rotated ? video.width : video.height);
  assert(Number(streams[0].nb_read_packets) > 0);
  if (video.nb_frames)
    assert.equal(streams[0].nb_read_packets, video.nb_frames);
  if (streams.length > 1) assert.equal(streams[1].codec_name, "aac");
  const hash = digest.digest();
  assert(hash.equals(row.digest));
  return { streams, hash };
}

async function run(binary, input) {
  const s = await server(0, resolve(binary));
  let db;
  try {
    const a = client(s.base),
      user = { username: "owner", password: password() };
    await a("setup", { ...user, locale: "en-US", encrypted: true });
    await a("sessions", user);
    await a("vault/verify-recovery", await a("vault/setup", user));
    await a(
      "admin/settings",
      { encrypted: true, hours: 24, performance: "fast" },
      "PATCH",
    );
    const folder = (await a("fnos/roots")).items[0].source;
    const scan = await a("fnos/scans", {
      items: [{ ...folder, path: "batch" }],
    });
    assert.equal(scan.total, 1);
    db = new DatabaseSync(join(s.data, "library.sqlite"), { readOnly: true });
    db.exec("pragma busy_timeout=3000");
    const state = db.prepare(
      "SELECT j.state,j.outcome,j.notice,a.batch FROM jobs j JOIN assets a ON a.id=j.asset",
    );
    const interrupted = db.prepare(
      "SELECT 1 FROM fnos_tasks WHERE state IN ('partial','waiting','blocked','cancelled')",
    );
    const start = performance.now();
    await a("fnos/imports", {
      request: scan.id,
      scan: scan.id,
      order: [0],
      processing: { video: { format: "av1" } },
      destinations: [{ folder: "batch", group: "new:benchmark" }],
    });
    let peakChildMiB = 0,
      reservedMiB = 0,
      next = 0,
      previous;
    const stages = {};
    while (true) {
      const job = state.get();
      if (job?.state === "done") {
        assert.equal(job.outcome, "transcoded");
        assert(!job.notice);
        break;
      }
      assert(!interrupted.get() && !["waiting", "failed"].includes(job?.state));
      const ms = Math.round(performance.now() - start);
      assert(ms < 24 * 3600 * 1000);
      const stage = job
        ? (await a("jobs?batch=" + job.batch)).items[0]?.stage
        : "import";
      if (stage) stages[stage] ??= ms;
      if (ms >= next || stage !== previous) {
        peakChildMiB = Math.max(peakChildMiB, childMiB(s.pid));
        reservedMiB = Math.max(
          reservedMiB,
          (await a("admin/resources")).reservedMib,
        );
        if (process.env.YO_BENCH_TRACE === "1")
          console.error(
            JSON.stringify({ ms, stage, peakChildMiB, reservedMiB }),
          );
        next = ms + 1000;
        previous = stage;
      }
      await sleep(250);
    }
    const ms = Math.round(performance.now() - start);
    const row = db
      .prepare(
        "SELECT v.id,v.asset,v.size,i.digest,a.width,a.height,a.duration FROM variants v JOIN integrity i ON i.id=v.id JOIN assets a ON a.id=v.asset WHERE a.visible=1 AND v.purpose='main' AND v.verified=1 AND v.mime='video/mp4'",
      )
      .get();
    assert(row);
    const { streams, hash } = await verify(a, row, input);
    console.log(
      JSON.stringify({
        ms,
        stages,
        peakChildMiB,
        reservedMiB,
        streams,
        bytes: row.size,
        duration: row.duration,
      }),
    );
    return hash;
  } finally {
    db?.close();
    await s.close();
  }
}
try {
  await mkdir(join(root, "batch"));
  const path = join(root, "batch", "input.mp4");
  await copyFile(source, path, constants.COPYFILE_FICLONE);
  const { streams } = JSON.parse(
    execFileSync(
      "ffprobe",
      [
        "-v",
        "error",
        "-protocol_whitelist",
        "file",
        "-f",
        "mov",
        "-show_entries",
        "stream=codec_type,width,height,nb_frames:stream_side_data=rotation",
        "-of",
        "json",
        path,
      ],
      { encoding: "utf8" },
    ),
  );
  let expected;
  for (const binary of binaries) {
    const actual = await run(binary, streams);
    if (expected) assert(actual.equals(expected), "AV1 output bytes changed");
    expected = actual;
  }
} finally {
  await rm(root, { recursive: true, force: true });
}
