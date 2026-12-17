// 仅在两个新建的随机 Compose 项目中执行。备份在内存中传递。
import { pdf } from "../support/pdf.mjs";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import {
  activeJobs,
  client,
  fixture,
  password,
  importFile,
  submitFile,
} from "../support/api.mjs";
const image = "yochacha-check-gallery:latest";
const prefix = "yo-test-" + randomUUID().slice(0, 12);
const origin = prefix + "-origin",
  clone = prefix + "-restore";
const base = "http://127.0.0.1:4497";
const docker = (args, input) =>
  execFileSync("docker", args, {
    input,
    maxBuffer: 32 << 20,
    env: { ...process.env, YOCHACHA_PORT: "4497", YOCHACHA_SECURE: "0" },
  });
function compose(name, ...args) {
  return docker(
    ["compose", "-p", name, "-f", "compose.yaml", "-f", "-", ...args],
    "services:\n  gallery:\n    image: " + image + "\n",
  );
}
function up(name) {
  compose(name, "up", "-d", "--no-build", "--wait", "--wait-timeout", "45");
}
const owner = { username: "owner", password: password() },
  recipient = { username: "recipient", password: password() };
const a = client(base),
  b = client(base);
try {
  up(origin);
  await a("setup", { locale: "en-US", ...owner, encrypted: true });
  await a("sessions", owner);
  const { recovery } = await a("vault/setup", owner);
  await a("vault/verify-recovery", { recovery });
  await a("admin/users", recipient);
  await b("sessions", recipient);
  recipient.password = password();
  await b("me/password", recipient);
  await b("sessions", recipient);
  await b("vault/verify-recovery", await b("vault/setup", recipient));
  const vid = await importFile(a, fixture(true), "片段.mp4", "", "video", {
    video: { format: "av1" },
  });
  const img = await importFile(a, fixture(), "画面.png", "", "image", {
    image: { format: "avif" },
  });
  let jobs;
  for (let i = 0; i < 100; i++) {
    await sleep(400);
    jobs = (await a("jobs?history=true")).items;
    if (jobs.length === 2) break;
  }
  console.log(
    "Linux worker",
    jobs.map((j) => [j.state, j.error]),
  );
  assert.equal(jobs.length, 2);
  const v = await a("assets/" + vid + "/playback");
  assert(jobs.every((j) => !j.notice));
  assert.equal((await a("assets/" + img + "/playback")).mime, "image/avif");
  const sourcePdf = pdf(6, 1200000);
  const book = await importFile(a, sourcePdf, "Inside.pdf", "", "pdf");
  const bookPath = "assets/" + book + "/reading-position";
  const before = await a(bookPath);
  await a(bookPath, { ...before, page: 4 }, "PUT");
  const shelf = await a("categories", { name: "Art", presentation: "book" });
  await a("assets/" + book, { title: "Inside", category: shelf.id }, "PATCH");
  const src = execFileSync(
    "ffmpeg",
    [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "nullsrc=s=1280x900,geq=random(1)*255:128:128",
      "-frames:v",
      "1",
      "-c:v",
      "png",
      "-f",
      "image2pipe",
      "pipe:1",
    ],
    { maxBuffer: 8 << 20 },
  );
  assert(src.length > 1048577);
  const asset = await importFile(a, src, "跨块.png", "new:留存");
  const collection = (await a("collections")).items[0];
  const grant = await a("collections/" + collection.id + "/shares", {
    username: recipient.username,
  });
  // Merge a private mixed-media collection into an already shared target.
  const source = await a("collections", { title: "Temporary" });
  await a(
    "collections/" + source.id + "/items",
    { items: [vid, book], revision: 0 },
    "PUT",
  );
  const merge = {
    kind: "merge",
    sourceIds: [source.id],
    targetId: collection.id,
  };
  const organize = "collections/organize/";
  const { previewToken } = await a(organize + "preview", merge);
  await a(organize + "commit", {
    operationId: randomUUID(),
    previewToken,
    request: merge,
  });
  const path = "assets/" + asset;
  const original = await a(path + "/playback");
  const file = path + "/variants/" + original.id;
  const unfinished = await submitFile(
    a,
    fixture(true),
    "pending.mp4",
    "",
    "video",
    { video: { format: "av1" } },
  );
  await a("vault/lock", {});
  compose(origin, "stop");
  const archive = docker([
    "run",
    "--rm",
    "-v",
    origin + "_library:/data:ro",
    "--entrypoint",
    "tar",
    image,
    "-C",
    "/data",
    "-cf",
    "-",
    ".",
  ]);
  for (const secret of [recovery, owner.password, recipient.password])
    assert(!archive.includes(secret));
  assert(!archive.includes(src.subarray(0, 64)));
  compose(clone, "create", "--no-build");
  docker(
    [
      "run",
      "--rm",
      "-i",
      "-v",
      clone + "_library:/data",
      "--entrypoint",
      "sh",
      image,
      "-ec",
      "tar -C /data -xf - && touch /data/clear-sessions",
    ],
    archive,
  );
  up(clone);
  await b("shared", undefined, "GET", 401);
  await b("sessions", recipient);
  const res = await b(file + "?grant=" + grant.id, undefined, "GET", 206, {
    range: "bytes=1048574-1048577",
  });
  assert(res.equals(src.subarray(1048574, 1048578)));
  owner.password = password();
  await a("vault/recover", { ...owner, recovery });
  await a("sessions", owner);
  assert((await a(file)).equals(src));
  assert.equal((await a(bookPath)).page, 4);
  await a("collections/" + source.id, undefined, "GET", 404);
  assert.deepEqual(
    (await a("collections/" + collection.id)).items
      .map((item) => item.id)
      .sort(),
    [asset, book, vid].sort(),
  );
  assert.deepEqual(
    await b(
      "assets/" + book + "/variants/" + before.version + "?grant=" + grant.id,
    ),
    sourcePdf,
  );
  assert(
    (await a("assets/" + book + "/variants/" + before.version)).equals(
      sourcePdf,
    ),
  );
  assert.equal(
    (await a("gallery?view=assets&category=" + shelf.id)).items[0].id,
    book,
  );
  {
    const recovered = await a("assets/" + vid + "/variants/" + v.id);
    assert.equal(recovered.length, v.size);
    execFileSync(
      "ffmpeg",
      ["-v", "error", "-xerror", "-i", "pipe:0", "-f", "null", "-"],
      { input: recovered },
    );
  }
  assert.equal(
    (await activeJobs(a)).find((j) => j.id === unfinished).state,
    "waiting",
  );
  console.log(
    "PASS backup, fresh volume, independent share, recovery, cross-block and full reads, no resumed grant",
  );
} finally {
  for (const name of [clone, origin]) compose(name, "down", "--volumes");
}
