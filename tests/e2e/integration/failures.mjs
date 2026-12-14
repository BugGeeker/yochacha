import { server, client, password, importFile, fixture } from "../support/api.mjs";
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
  await a("setup", { ...owner, token: s.token, encrypted: false });
  await a("sessions", owner);
  const retained = [];
  for (const codec of ["libx264", "libsvtav1"]) {
    await writeFile(marker, codec);
    const id = await importFile(a, src, "影像.mp4", "", "video");
    const job = await wait(id, "failed");
    const all = await versions(id);
    assert(all.some((v) => v.purpose === "original"));
    assert(!all.some((v) => v.purpose === "av1"));
    assert.equal(
      all.some((v) => v.purpose === "h264"),
      codec === "libsvtav1",
    );
    assert(
      (
        await get(
          id,
          all.find((v) => v.purpose === "original"),
        )
      ).equals(src),
    );
    retained.push({ id, job });
  }
  console.log("PASS H.264 and AV1 failure separately, original still readable");
  await writeFile(marker, "none");
  for (const { id, job } of retained) {
    await a("jobs/" + id + "/retry", {});
    const next = await wait(id, "cleanup");
    assert.equal(next.expires, job.expires);
  }
  await s.restart();
  await a("sessions", owner);
  for (const { id, job } of retained) {
    await wait(id, "waiting");
    await a("job-batches/" + job.batch + "/reauthorize", {});
  }
  const noAudio = await importFile(a, silent, "无声.mp4", "", "video");
  const rotatedPath = join(dir, "rotated.mp4");
  execFileSync(binary, [
    "-v",
    "error",
    "-display_rotation",
    "90",
    "-i",
    tail,
    "-c",
    "copy",
    rotatedPath,
  ]);
  const rotated = await importFile(
    a,
    await readFile(rotatedPath),
    "方向.mp4",
    "",
    "video",
  );
  const damaged = await importFile(a, src, "复核.mp4", "", "video");
  const pending = await wait(damaged, "cleanup");
  await a("jobs/" + damaged + "/pause", {});
  assert.equal((await wait(damaged, "waiting")).id, damaged);
  const replacement = (await versions(damaged)).find(
    (v) => v.purpose === "av1",
  );
  const output = join(s.data, "objects", replacement.id.replaceAll("-", ""));
  const bytes = await readFile(output);
  bytes[bytes.length - 128] ^= 1;
  await writeFile(output, bytes);
  await a("job-batches/" + pending.batch + "/reauthorize", {});
  const alpha = await importFile(a, png, "透明.png", "");
  const animated = await importFile(a, gif, "序列.gif", "");
  await a("sessions/current", undefined, "DELETE");
  await sleep(1800);
  await a("sessions", owner);
  for (const { id } of retained) {
    await wait(id, "done");
    assert(!(await versions(id)).some((v) => v.purpose === "original"));
  }
  await wait(noAudio, "done");
  for (const v of await versions(noAudio)) {
    const data = await get(noAudio, v);
    const streams = JSON.parse(
      execFileSync(
        "ffprobe",
        [
          "-v",
          "error",
          "-show_entries",
          "stream=codec_type",
          "-of",
          "json",
          "pipe:0",
        ],
        { input: data },
      ),
    ).streams;
    assert(!streams.some((t) => t.codec_type === "audio"));
  }
  assert.equal(
    (await versions(noAudio)).filter((v) => ["av1", "h264"].includes(v.purpose))
      .length,
    2,
  );
  assert((await readFile(tail)).equals(silent));
  await wait(damaged, "failed");
  const original = (await versions(damaged)).find(
    (v) => v.purpose === "original",
  );
  assert((await get(damaged, original)).equals(src));
  assert(!(await versions(damaged)).some((v) => v.id === replacement.id));
  await a("jobs/" + damaged + "/retry", {});
  await wait(damaged, "cleanup");
  assert(
    (await versions(damaged)).some(
      (v) => v.purpose === "av1" && v.id !== replacement.id,
    ),
  );
  await wait(rotated, "done");
  const rotatedMeta = (await a("gallery?view=assets")).items.find(
    (c) => c.id === rotated,
  );
  assert.equal(rotatedMeta.width, 192);
  assert.equal(rotatedMeta.height, 352);
  console.log(
    "PASS 90-degree rotation, pause, corruption before cleanup preserves original",
  );
  await wait(alpha, "done");
  assert((await versions(alpha)).some((v) => v.mime === "image/webp"));
  await wait(animated, "done");
  assert((await get(animated, (await versions(animated))[0])).equals(gif));
  console.log(
    "PASS retry without renewal, cleanup restart, logout, silent tail-index MP4, alpha WebP, animation retained",
  );
} finally {
  await s.close();
  await rm(dir, { recursive: true, force: true });
}
