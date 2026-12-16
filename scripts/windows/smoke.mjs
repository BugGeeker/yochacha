// Run against a staged Windows installation. Never open the user's own library.
import {
  client,
  fixture,
  password,
  importFile,
  backupTask,
} from "../../tests/e2e/support/api.mjs";
import { pdf } from "../../tests/e2e/support/pdf.mjs";
import { videoWithStopChecks } from "./task-exit.mjs";
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, delimiter } from "node:path";
import { createServer } from "node:net";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";

const app = resolve(process.argv[2]);
const service = join(app, "yochacha.exe");
process.env.PATH = join(app, "bin") + delimiter + process.env.PATH;
// Never inherit storage, CDN or authentication overrides from the real server.
const env = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !/^YOCHACHA_/i.test(key)),
);
const probe = createServer();
probe.listen(0, "127.0.0.1");
await once(probe, "listening");
const port = probe.address().port;
await new Promise((done) => probe.close(done));
const base = "http://127.0.0.1:" + port;
const data = await mkdtemp(join(tmpdir(), "私匣 Windows "));
let child, lines;
async function start() {
  child = spawn(service, [], {
    cwd: app,
    windowsHide: true,
    stdio: ["pipe", "pipe", "inherit"],
    env: {
      ...env,
      YOCHACHA_TRAY: "1",
      YOCHACHA_DATA: data,
      YOCHACHA_WEB: join(app, "web"),
      YOCHACHA_BACKUPS: join(data, "backups"),
      YOCHACHA_MEDIA: join(data, "objects"),
      YOCHACHA_BIND: "127.0.0.1:" + port,
      YOCHACHA_SECURE: "0",
    },
  });
  lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  assert.equal((await lines.next()).value, "READY");
  assert.equal((await fetch(base + "/api/health")).status, 200);
}
async function command(input) {
  child.stdin.write(input + "\n");
  const reply = await lines.next();
  assert(!reply.done, "Service closed the tray channel during " + input);
  return reply.value;
}
async function cancelDuring(task, expected = "CONFIRM") {
  const result = await command("PREPARE");
  assert.equal(
    result,
    expected,
    task + " returned " + result + ", expected " + expected,
  );
  assert.equal((await fetch(base + "/api/health")).status, 503);
  assert.equal(await command("CANCEL"), "RESUMED");
  assert.equal((await fetch(base + "/api/health")).status, 200);
  console.log("PASS", task, expected, "cancel and resume");
}
async function prepare() {
  for (let i = 0; i < 300; i++) {
    const reply = await command("PREPARE");
    if (reply !== "WAIT") return reply;
    await sleep(100);
  }
  throw Error("stop timeout");
}
async function stop() {
  assert.equal(await prepare(), "IDLE");
  const done = once(child, "exit");
  child.stdin.end("STOP\n");
  assert.equal((await done)[0], 0);
  child = null;
}
async function check() {
  await writeFile(
    join(data, "release-check.json"),
    JSON.stringify({ checked_at: Math.floor(Date.now() / 1000), tag: null }),
  );
  await start();
  // Bind a different ephemeral port so only the library lock can block this launch.
  const second = spawnSync(service, [], {
    windowsHide: true,
    cwd: app,
    timeout: 10000,
    encoding: "utf8",
    env: {
      ...env,
      YOCHACHA_DATA: data,
      YOCHACHA_BIND: "127.0.0.1:0",
      YOCHACHA_TRAY: "1",
    },
  });
  assert.ifError(second.error);
  assert.equal(second.status, 1);
  assert.match(second.stderr, /当前数据目录已被使用/);
  assert.equal(await prepare(), "IDLE");
  assert.equal(await command("CANCEL"), "RESUMED");
  const a = client(base),
    login = { username: "owner", password: password() };
  await a("setup", { ...login, locale: "zh-CN", encrypted: true });
  await a("sessions", login);
  await a("vault/verify-recovery", await a("vault/setup", login));
  assert.equal((await a("admin/cdn")).managed_port, port);
  console.log(
    "PASS initialize encrypted library, CDN port and cancel shutdown",
  );
  const id = await importFile(a, fixture(), "demo.png", "", "image");
  const file =
    "assets/" + id + "/variants/" + (await a("assets/" + id + "/playback")).id;
  const expected = await a(file);
  assert(expected.length > 0);
  const video = await videoWithStopChecks(a, cancelDuring);
  const videoFile =
    "assets/" +
    video +
    "/variants/" +
    (await a("assets/" + video + "/playback")).id;
  const bytes = await a(videoFile);
  const media = join(data, "test.mp4");
  await writeFile(media, bytes);
  assert.equal(
    execFileSync(
      "ffprobe",
      [
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=codec_name",
        "-of",
        "csv=p=0",
        media,
      ],
      { encoding: "utf8" },
    ).trim(),
    "av1",
  );
  console.log("PASS image and AV1 transcode");
  const doc = await importFile(a, pdf(3), "样本.pdf", "", "pdf");
  const pos = await a("assets/" + doc + "/reading-position");
  assert.deepEqual(
    await a("assets/" + doc + "/variants/" + pos.version),
    pdf(3),
  );
  console.log("PASS PDF");
  const proof = { password: login.password, backupPassword: password() };
  const { taskId } = await a("admin/backups", { mode: "server", ...proof });
  await cancelDuring("server backup", "WAIT");
  for (let i = 0; i < 300; i++) {
    const t = await backupTask(a, taskId);
    if (t.phase === "ready") break;
    assert.notEqual(t.phase, "failed", t.error);
    if (i === 299) throw Error("Backup timeout");
    await sleep(100);
  }
  await stop();
  await start();
  assert.deepEqual(await a(file), expected);
  console.log("PASS restart and retained session");
  const plan = await a("admin/restores/preview", {
    ...proof,
    source: taskId,
    server: true,
  });
  await a("admin/restores/" + plan.id + "/start", {
    ...proof,
    admin: login.username,
    adminPassword: login.password,
    confirm: true,
  });
  for (let i = 0; i < 400; i++) {
    await sleep(100);
    if (!(await a("status")).maintenance) break;
  }
  assert.equal((await a("status")).user, null);
  await a("sessions", login);
  assert.deepEqual(await a(file), expected);
  assert(
    (await a(videoFile)).equals(bytes),
    "Restored video differs from the published AV1 file",
  );
  await stop();
  console.log("PASS YCB restore, session reset and media integrity");
}
const deadline = setTimeout(() => {
  child?.stdin.end();
  process.exit(1);
}, 240000);
try {
  await check();
} finally {
  clearTimeout(deadline);
  if (child && child.exitCode === null) {
    const done = once(child, "exit");
    child.stdin.end();
    await done;
  }
  await rm(data, { recursive: true, force: true, maxRetries: 5 });
}
