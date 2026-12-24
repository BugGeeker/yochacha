import {
  activeJobs,
  server,
  client,
  password,
  importFile,
  submitFile,
  published,
  fixture,
} from "../support/api.mjs";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
const dir = await mkdtemp(join(tmpdir(), "yo-fault-"));
const binary = execFileSync("which", ["ffmpeg"], { encoding: "utf8" }).trim();
const marker = join(dir, "fail");
await writeFile(
  join(dir, "ffmpeg"),
  `#!/bin/sh
mode=$(cat '${marker}' 2>/dev/null)
case "$mode $* " in
  short*" -protocol_whitelist pipe "*|short-both*" -progress pipe:1 "*)
    cat >/dev/null
    printf 'frame=24\\nout_time_us=1000000\\nprogress=end\\n'
    exit 0 ;;
  short*" -f null - "*) touch '${dir}/stored-short' ;;
esac
for opt in "$@"; do
 if [ "$opt" = "null" ] && [ "$mode" = "pipe" ]; then
   touch '${dir}/stored-decode'
 fi
 if [ "$opt" = "libx264" ] && [ "$mode" = "hold" ]; then
   if mkdir '${dir}/first' 2>/dev/null; then
     while [ ! -f '${dir}/resume' ]; do sleep 0.1; done
   else
     touch '${dir}/second'
     exec sleep 30
   fi
 fi
 if [ "$opt" = "$mode" ]; then exit 1; fi
done
exec '${binary}' "$@"
`,
  { mode: 0o700 },
);
const src = fixture(true);
const tail = join(dir, "silent.mp4");
execFileSync(binary, [
  "-v",
  "error",
  "-f",
  "lavfi",
  "-i",
  "testsrc2=size=352x192:duration=1:rate=24",
  "-an",
  "-c:v",
  "libx264",
  "-crf",
  "8",
  tail,
]);
const silent = await readFile(tail);
assert(silent.indexOf("moov") > silent.indexOf("mdat"));
const png = execFileSync(binary, [
  "-v",
  "error",
  "-f",
  "lavfi",
  "-i",
  "color=c=blue@0.3:s=120x120,format=rgba",
  "-frames:v",
  "1",
  "-compression_level",
  "0",
  "-c:v",
  "png",
  "-f",
  "image2pipe",
  "pipe:1",
]);
const gif = execFileSync(binary, [
  "-v",
  "error",
  "-f",
  "lavfi",
  "-i",
  "testsrc2=s=100x100:d=0.3:r=10",
  "-f",
  "gif",
  "pipe:1",
]);
process.env.PATH = dir + ":" + process.env.PATH;
const s = await server(4494);
const a = client(s.base);
const playback = (id) => a("assets/" + id + "/playback");
const get = (id, v) => a("assets/" + id + "/variants/" + v.id);
try {
  const owner = { username: "owner", password: password() };
  await a("setup", { locale: "en-US", ...owner, encrypted: false });
  await a("sessions", owner);
  const retained = [];
  for (const [codec, format] of [
    ["libx264", "h264"],
    ["libsvtav1", "av1"],
  ]) {
    await writeFile(marker, codec);
    const id = await importFile(a, src, "影像.mp4", "", "video", {
      video: { format, quality: "balanced" },
    });
    const job = await published(a, id);
    assert(job.notice, JSON.stringify(job));
    assert.equal(job.outcome, "kept");
    assert.equal(job.mainSize, src.length);
    retained.push([id, src]);
  }
  await writeFile(marker, "none");
  const viewer = { username: "viewer", password: password() };
  await a("admin/users", viewer);
  const b = client(s.base);
  await b("sessions", viewer);
  viewer.password = password();
  await b("me/password", { password: viewer.password });
  await b("sessions", viewer);
  const album = await a("collections", { title: "shared" });
  const grant = await a("collections/" + album.id + "/shares", {
    username: viewer.username,
  });
  for (const params of [
    ["-c:v", "libx264", "-vf", "setsar=4/3", "-c:a", "copy"],
    ["-map", "0:v", "-map", "0:a", "-map", "0:a", "-c", "copy"],
    [
      "-c:v",
      "libx264",
      "-x264-params",
      "transfer=smpte2084:colorprim=bt2020:colormatrix=bt2020nc",
      "-c:a",
      "copy",
    ],
  ]) {
    const input = execFileSync(
      binary,
      [
        "-v",
        "error",
        "-i",
        "pipe:0",
        ...params,
        "-movflags",
        "frag_keyframe+empty_moov",
        "-f",
        "mp4",
        "pipe:1",
      ],
      { input: src },
    );
    const { streams } = JSON.parse(
      execFileSync(
        "ffprobe",
        [
          "-v",
          "error",
          "-show_entries",
          "stream=codec_type,color_transfer,sample_aspect_ratio",
          "-of",
          "json",
          "pipe:0",
        ],
        { input },
      ),
    );
    if (params.includes("-x264-params"))
      assert.equal(streams[0].color_transfer, "smpte2084");
    else if (params.includes("setsar=4/3"))
      assert.equal(streams[0].sample_aspect_ratio, "4:3");
    else
      assert.equal(streams.filter((s) => s.codec_type === "audio").length, 2);
    const id = await importFile(a, input, "special.mp4", "", "video", {
      video: { format: "av1" },
    });
    assert.match((await published(a, id)).notice, /Special tracks/);
    retained.push([id, input]);
  }
  const gifId = await importFile(
    a,
    gif,
    "animation.gif",
    "existing:" + album.id,
    "image",
    {
      image: { format: "webp", maxWidth: 50 },
    },
  );
  assert((await published(a, gifId)).notice);
  // Read the same persisted notice under five account preferences.
  for (const [locale, expected] of [
    ["zh-CN", "动画或特殊图片格式"],
    ["zh-TW", "動畫或特殊圖片格式"],
    ["ja-JP", "アニメーション画像または特殊な画像形式です。"],
    ["ko-KR", "애니메이션 이미지이거나 특수한 이미지 형식입니다."],
    ["en-US", "The image is animated or uses a special format."],
  ]) {
    await a("me/language", { locale }, "PATCH");
    const history = await a("jobs?history=true&notices=true");
    const entry = history.items.find((item) => item.id === gifId);
    assert.equal(entry.notice, expected);
    assert.equal(entry.state, "done");
    assert.equal(entry.outcome, "kept");
    assert.equal(entry.mainSize, gif.length);
  }
  retained.push([gifId, gif]);
  const v = await playback(gifId);
  const accessible =
    "assets/" + gifId + "/variants/" + v.id + "?grant=" + grant.id;
  assert((await b(accessible)).equals(gif));
  assert.equal((await b("status")).processing.image, null);
  await a(
    "collections/" + album.id + "/shares/" + grant.id,
    undefined,
    "DELETE",
  );
  await b(accessible, undefined, "GET", 404);
  const notices = await a("jobs?notices=true");
  assert.deepEqual(notices, await a("jobs?history=true&notices=true"));
  assert.equal(notices.notices, retained.length);
  assert(notices.items.every((j) => j.notice));
  assert.deepEqual(
    (await a("jobs?history=true&notices=true&offset=2")).items,
    notices.items.slice(2),
  );
  assert.equal((await b("jobs?history=true&notices=true")).notices, 0);
  const alpha = await importFile(a, png, "alpha.png", "", "image", {
    image: { format: "webp" },
  });
  assert.equal((await playback(alpha)).mime, "image/webp");
  const noAudio = await importFile(a, silent, "silent.mp4", "", "video", {
    video: { format: "h264", quality: "balanced" },
  });
  assert.equal((await published(a, noAudio)).notice, null);
  const encoded = await get(noAudio, await playback(noAudio));
  assert(!encoded.equals(silent));
  await s.restart();
  await a("sessions", owner);
  for (const [id, input] of retained) {
    assert((await get(id, await playback(id))).equals(input));
    assert((await published(a, id)).notice);
  }
  // Oversized images and malformed JPEG headers must be classified and repaired.
  const wide = execFileSync(binary, [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "color=c=black:s=16385x16",
    "-frames:v",
    "1",
    "-c:v",
    "png",
    "-f",
    "image2pipe",
    "pipe:1",
  ]);
  const wideId = await submitFile(a, wide, "wide.png", "");
  const wideJob = await (async () => {
    for (let i = 0; i < 200; i++) {
      const job = (await activeJobs(a)).find((j) => j.id === wideId);
      if (job?.state === "failed") return job;
      await sleep(100);
    }
    throw Error("oversized image job timeout");
  })();
  assert.equal(wideJob.error, "The image is too large to process.");

  const jpeg = execFileSync(binary, [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "color=c=white:s=64x64",
    "-frames:v",
    "1",
    "-c:v",
    "mjpeg",
    "-f",
    "image2pipe",
    "pipe:1",
  ]);
  const sos = jpeg.indexOf(Buffer.from([0xff, 0xda]));
  const body = Buffer.from([0xff, 0xd0, 0x12, 0x34, 0x56]);
  const bogus = Buffer.concat([
    Buffer.from([0xff, 0x00, 0x00, body.length + 2]),
    body,
  ]);
  await importFile(
    a,
    Buffer.concat([jpeg.subarray(0, sos), bogus, jpeg.subarray(sos)]),
    "repair.jpg",
    "",
  );

  // Batch retry/discard apply to the whole import batch, not only one page.
  const failedBatch = await a("imports", {
    request: password(),
    items: Array.from({ length: 21 }, (_, i) => ({
      kind: "image",
      name: `bad-${i + 1}.png`,
      group: "",
    })),
    processing: {},
  });
  for (const asset of failedBatch.items) {
    await a(
      "imports/" + failedBatch.id + "/items/" + asset,
      fixture().subarray(0, 20),
      "PUT",
    );
  }
  await a("imports/" + failedBatch.id + "/commit", {});
  for (let i = 0; i < 200; i++) {
    const { items } = await a("jobs?batch=" + failedBatch.id + "&limit=500");
    if (
      items.length === failedBatch.items.length &&
      items.every((j) => j.state === "failed")
    )
      break;
    await sleep(100);
  }
  await b("sessions", viewer);
  await b("job-batches/" + failedBatch.id + "/retry", {}, "POST", 409);
  await b("job-batches/" + failedBatch.id, undefined, "DELETE", 409);
  await a("job-batches/" + failedBatch.id + "/retry", {});
  let retried = false;
  for (let i = 0; i < 200; i++) {
    const { items } = await a("jobs?batch=" + failedBatch.id + "&limit=500");
    if (
      items.length === failedBatch.items.length &&
      items.every((j) => j.state === "failed" && j.attempt >= 2)
    ) {
      retried = true;
      break;
    }
    await sleep(100);
  }
  assert(retried, "batch retry must restart every failed task");
  const discardPath = "job-batches/" + failedBatch.id + "/discard";
  const db = new DatabaseSync(join(s.data, "library.sqlite"));
  db.exec("PRAGMA busy_timeout=5000");
  const [first, second, last] = failedBatch.items;
  const setState = db.prepare("UPDATE jobs SET state=? WHERE asset=?");
  try {
    // Hold two simulated running jobs across the preview, including one
    // which fails while the confirmation dialog is open.
    setState.run("running", first);
    setState.run("running", second);
    setState.run("waiting", last);
    const plan = await a(discardPath + "?all=false");
    assert.equal(plan.assets.length, 19);
    const all = await a(discardPath + "?all=true");
    assert.equal(all.assets.length, 21);
    await b(discardPath + "?all=true", undefined, "GET", 409);
    await b(discardPath, all, "POST", 409);
    setState.run("failed", second);
    await a(discardPath, plan, "POST", 409);
    db.exec(
      "CREATE TRIGGER stop_discard BEFORE DELETE ON assets BEGIN SELECT RAISE(ABORT,'rollback'); END",
    );
    await a(discardPath, all, "POST", 500);
    db.exec("DROP TRIGGER stop_discard");
    assert.equal((await a(discardPath + "?all=true")).assets.length, 21);
    await a(discardPath, await a(discardPath + "?all=false"));
    assert.deepEqual((await a(discardPath + "?all=true")).assets, [first]);
    await a("job-batches/" + failedBatch.id, undefined, "DELETE", 409);
    // A stale full preview is safe when only a subset remains.
    await a(discardPath, all);
    await a(discardPath, all, "POST", 409);
    assert.equal(
      db.prepare("SELECT count(*) n FROM staging JOIN variants USING(id)").get()
        .n,
      0,
    );
  } finally {
    db.close();
  }
  // Only the streaming decoder has the single-protocol allowlist "pipe".
  // If it exits early, also require a successful decode of the stored MP4.
  // On smaller hosts this is the normal serial verification path.
  await a(
    "admin/settings",
    { encrypted: false, hours: 24, performance: "fast" },
    "PATCH",
  );
  for (const mode of ["pipe", "short"]) {
    await writeFile(marker, mode);
    const checked = await importFile(a, src, mode + ".mp4", "", "video", {
      video: { format: "av1" },
    });
    assert.equal((await published(a, checked)).outcome, "transcoded");
    await readFile(
      join(dir, mode === "pipe" ? "stored-decode" : "stored-short"),
    );
  }
  // Neither AV1 check covers the two-second fixture. Validate and retain
  // the source even when both decoder processes report success.
  await writeFile(marker, "short-both");
  const short = await importFile(a, src, "short-both.mp4", "", "video", {
    video: { format: "av1" },
  });
  const kept = await published(a, short);
  assert.equal(kept.outcome, "kept");
  assert(kept.notice);
  assert((await get(short, await playback(short))).equals(src));
  // Preview while the first real encoder is held. Publish that item, then
  // discard the next running encoder and its queued sibling in one request.
  await a(
    "admin/settings",
    { encrypted: false, hours: 24, performance: "eco" },
    "PATCH",
  );
  await writeFile(marker, "hold");
  const live = await a("imports", {
    request: password(),
    items: [1, 2, 3].map((n) => ({
      kind: "video",
      name: n + ".mp4",
      group: "",
    })),
    processing: { video: { format: "h264", quality: "balanced" } },
  });
  for (const id of live.items) {
    await a("imports/" + live.id + "/items/" + id, src, "PUT");
  }
  await a("imports/" + live.id + "/commit", {});
  const route = "job-batches/" + live.id + "/discard";
  const preview = await a(route + "?all=true");
  assert.deepEqual(preview.assets, live.items);
  await writeFile(join(dir, "resume"), "");
  await published(a, live.items[0]);
  for (let n = 0; n < 300; n++) {
    if (
      await readFile(join(dir, "second")).then(
        () => true,
        () => false,
      )
    )
      break;
    await sleep(50);
  }
  await readFile(join(dir, "second"));
  const unfinished = (await a("jobs?batch=" + live.id)).items;
  assert.deepEqual(
    unfinished.map((job) => job.state),
    ["running", "pending"],
  );
  for (const job of unfinished) {
    assert.equal(job.original, src.length);
    assert.equal(job.mainSize, null);
    assert.equal(job.outcome, null);
  }
  assert.equal((await a(route + "?all=true")).assets.length, 2);
  await a(route, preview);
  assert.equal((await a("jobs?batch=" + live.id)).total, 0);
  await s.restart();
  await a("sessions", owner);
  assert.equal((await playback(live.items[0])).mime, "video/mp4");
  for (const id of live.items.slice(1))
    await a("assets/" + id + "/playback", undefined, "GET", 404);
  assert.equal((await playback(alpha)).mime, "image/webp");
  assert.equal((await a("jobs?batch=" + failedBatch.id)).total, 0);
  await a(
    "assets/" + failedBatch.items[0] + "/playback",
    undefined,
    "GET",
    404,
  );

  console.log(
    "PASS both encoders unavailable, animated GIF, alpha, silent MP4, oversized image, malformed JPEG, batch retry/discard, restart",
  );
} finally {
  await s.close();
  await rm(dir, { recursive: true, force: true });
}
