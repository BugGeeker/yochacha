import {
  server,
  client,
  password,
  importFile,
  fixture,
} from "../support/api.mjs";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
const dir = await mkdtemp(join(tmpdir(), "yo-fault-"));
const binary = execFileSync("which", ["ffmpeg"], { encoding: "utf8" }).trim();
const marker = join(dir, "fail");
await writeFile(
  join(dir, "ffmpeg"),
  `#!/bin/sh
for opt in "$@"; do
 if [ "$opt" = "$(cat '${marker}')" ]; then exit 1; fi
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
async function wait(id, state) {
  for (let n = 0; n < 160; n++) {
    const j = (await a("jobs")).items.find((j) => j.id === id);
    if (j.state === state) return j;
    if (state !== "failed" && j.state === "failed") throw Error(j.error);
    await sleep(250);
  }
  throw Error("未到达 " + state);
}
const versions = async (id) => (await a("assets/" + id + "/playback")).items;
const get = (id, v) => a("assets/" + id + "/variants/" + v.id);
try {
  const owner = { username: "owner", password: password() };
  await a("setup", { ...owner, encrypted: false });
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
    const job = await wait(id, "done");
    assert(job.notice, JSON.stringify(job));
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
    assert.match((await wait(id, "done")).notice, /Special tracks/);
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
  assert((await wait(gifId, "done")).notice);
  // Read the same persisted notice under five account preferences.
  for (const [locale, expected] of [
    ["zh-CN", "动画或特殊图片格式，已保留原文件"],
    ["zh-TW", "動畫或特殊圖片格式，已保留原始檔"],
    ["ja-JP", "アニメーション画像または特殊な画像形式のため、元ファイルを保持しました。"],
    ["ko-KR", "애니메이션 이미지이거나 특수한 이미지 형식이어서 원본을 보관했습니다."],
    ["en-US", "The original was kept because the image is animated or uses a special format."],
  ]) {
    await a("me/language", { locale }, "PATCH");
    const history = await a("jobs?history=true&notices=true");
    const entry = history.items.find((item) => item.id === gifId);
    assert.equal(entry.notice, expected);
    assert.equal(entry.state, "done");
  }
  retained.push([gifId, gif]);
  const v = (await versions(gifId))[0];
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
  assert.equal(notices.notices, retained.length);
  assert(notices.items.every((j) => j.notice));
  assert.deepEqual(
    (await a("jobs?notices=true&offset=2")).items,
    notices.items.slice(2),
  );
  assert.equal((await b("jobs?notices=true")).notices, 0);
  const alpha = await importFile(a, png, "alpha.png", "", "image", {
    image: { format: "webp" },
  });
  assert.equal((await versions(alpha))[0].mime, "image/webp");
  const noAudio = await importFile(a, silent, "silent.mp4", "", "video", {
    video: { format: "h264", quality: "balanced" },
  });
  assert.equal((await wait(noAudio, "done")).notice, null);
  const encoded = await get(noAudio, (await versions(noAudio))[0]);
  assert(!encoded.equals(silent));
  await s.restart();
  await a("sessions", owner);
  for (const [id, input] of retained) {
    const all = await versions(id);
    assert.deepEqual(
      all.map((v) => v.purpose),
      ["main"],
    );
    assert((await get(id, all[0])).equals(input));
    assert((await wait(id, "done")).notice);
  }
  console.log(
    "PASS both encoders unavailable, animated GIF, alpha, silent MP4, restart",
  );
} finally {
  await s.close();
  await rm(dir, { recursive: true, force: true });
}
