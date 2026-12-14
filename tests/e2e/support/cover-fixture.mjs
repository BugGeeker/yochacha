import { fixture, importFile, password } from "../support/api.mjs";
import { execFileSync as exec } from "node:child_process";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
const gen = (args) =>
  exec("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", ...args, "pipe:1"], {
    maxBuffer: 8 << 20,
  });
const black = gen([
  "color=black:s=320x180",
  "-frames:v",
  "1",
  "-f",
  "image2pipe",
  "-c:v",
  "png",
]);
const vid = gen([
  "color=black:s=320x180:r=24:d=0.6[a];testsrc2=s=320x180:r=24:d=1.6[b];[a][b]concat=n=2:v=1:a=0",
  "-c:v",
  "libx264",
  "-crf",
  "8",
  "-movflags",
  "frag_keyframe+empty_moov",
  "-f",
  "mp4",
]);
export async function setup(s, a, encrypted) {
  const login = { username: "gallery", password: password() },
    backupPassword = password();
  await a("setup", { ...login, encrypted, token: s.token });
  await a("sessions", login);
  if (encrypted)
    await a("vault/verify-recovery", await a("vault/setup", login));
  const first = await importFile(a, black, "cover.png", "new:Series");
  const cid = (await a("collections")).items[0].id;
  const img = await importFile(a, fixture(), "002.png", "existing:" + cid);
  const video = await importFile(a, vid, "003.mp4", "existing:" + cid, "video");
  const p = "collections/" + cid;
  const other = (await a("collections", { title: "Manual" })).id;
  await a(
    "collections/" + other + "/items",
    { items: [img], revision: 0 },
    "PUT",
  );
  await a(
    "collections/" + other,
    { title: "Manual", cover: img, revision: 1 },
    "PATCH",
  );
  await a("collections", { title: "Empty" });
  for (let i = 0; i < 240; i++) {
    await sleep(200);
    const jobs = (await a("jobs")).items;
    const failed = jobs.find((x) => x.state === "failed");
    if (failed) throw Error("封面测试的媒体任务失败 · " + failed.error);
    if (jobs.length && jobs.every((x) => x.state === "done")) break;
  }
  const collection = await a(p);
  const thumb = collection.items.find((x) => x.id === video).thumbnail;
  assert.ok(thumb, "超时仍未生成视频封面");
  const data = await a("assets/" + video + "/variants/" + thumb);
  const gray = exec(
    "ffmpeg",
    [
      "-v",
      "error",
      "-i",
      "pipe:0",
      "-pix_fmt",
      "gray",
      "-f",
      "rawvideo",
      "pipe:1",
    ],
    { input: data },
  );

  return {
    login,
    backupPassword,
    cid,
    img,
    video,
    other,
    first,
    thumb,
    maxGray: gray.reduce((a, b) => Math.max(a, b), 0),
  };
}
export async function settled(a) {
  for (let i = 0; i < 300; i++) {
    const result = await a("jobs");
    if (!result.covers.pending) {
      assert.equal(result.covers.failed, 0);
      return;
    }
    await sleep(100);
  }
  throw Error("等待评估超时");
}
