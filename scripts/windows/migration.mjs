// Synthetic fixtures only. Credentials in the test manifest belong to ephemeral servers.
import {
  server,
  client,
  password,
  backupTask,
  fixture,
  importFile,
} from "../../tests/e2e/support/api.mjs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve, delimiter } from "node:path";
import { hash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";

const [, , mode, directory, staged] = process.argv;
assert(["create", "relay", "check"].includes(mode));
const dir = resolve(directory);
const binary = staged ? join(resolve(staged), "yochacha.exe") : undefined;
if (staged)
  process.env.PATH =
    join(resolve(staged), "bin") + delimiter + process.env.PATH;
const sha = (b) => hash("sha256", b);
async function sample(s, a, encrypted) {
  const owner = { username: "owner", password: password() };
  const member = { username: "guest", password: password() };
  const guest = client(s.base);
  await a("setup", { ...owner, locale: "zh-CN", encrypted });
  await a("sessions", owner);
  if (encrypted)
    await a("vault/verify-recovery", await a("vault/setup", owner));
  await a("admin/users", member);
  await guest("sessions", member);
  member.password = password();
  await guest("me/password", member);
  await guest("sessions", member);
  if (encrypted)
    await guest("vault/verify-recovery", await guest("vault/setup", member));
  const id = await importFile(
    a,
    fixture(),
    "迁移.png",
    "new:测试 图库",
    "image",
  );
  const album = (await a("collections")).items[0].id;
  const grant = (
    await a("collections/" + album + "/shares", { username: member.username })
  ).id;
  const asset = "assets/" + id;
  const file = asset + "/variants/" + (await a(asset + "/playback")).id;
  return {
    owner,
    member,
    id,
    album,
    grant,
    file,
    digest: sha(await a(file)),
    backupPassword: password(),
  };
}
async function save(a, meta, path) {
  const { taskId } = await a("admin/backups", {
    mode: "browser",
    password: meta.owner.password,
    backupPassword: meta.backupPassword,
  });
  for (let i = 0; i < 300; i++) {
    const task = await backupTask(a, taskId);
    if (task.phase === "ready") {
      const body = await a("admin/backups/" + taskId + "/download");
      await writeFile(path, body, { flag: "wx" });
      return;
    }
    assert.notEqual(task.phase, "failed", task.error);
    await sleep(100);
  }
  throw Error("Export timeout");
}
async function restore(s, a, meta, path) {
  const bytes = await readFile(path);
  const token = { "x-setup-token": s.token };
  const size = 4 << 20;
  const blocks = [];
  for (let i = 0; i < bytes.length; i += size)
    blocks.push(bytes.subarray(i, i + size));
  const identity = sha(blocks.map(sha).join(""));
  const upload = "admin/backup-uploads";
  const t = await a(
    upload,
    { password: "", size: bytes.length, identity },
    "POST",
    200,
    token,
  );
  const up = upload + "/" + t.id;
  for (const [i, b] of blocks.entries())
    await a(up + "/chunks/" + i, b, "PUT", 200, {
      ...token,
      "x-chunk-sha256": sha(b),
    });
  await a(up + "/complete", {}, "POST", 200, token);
  const proof = { password: "", backupPassword: meta.backupPassword };
  const plan = await a(
    "admin/restores/preview",
    { ...proof, source: t.id, server: false },
    "POST",
    200,
    token,
  );
  assert.equal(plan.manifest.assets, 1);
  await a(
    "admin/restores/" + plan.id + "/start",
    {
      ...proof,
      admin: meta.owner.username,
      adminPassword: meta.owner.password,
      confirm: true,
    },
    "POST",
    200,
    token,
  );
  for (let n = 0; n < 400; n++) {
    await sleep(100);
    const state = await a("status", undefined, "GET", 200, token);
    if (!state.maintenance) {
      if (!state.setup) break;
      // A failed restore reopens the empty library. Report the rollback immediately.
      const task = await a(
        "admin/restores/" + plan.id,
        undefined,
        "GET",
        200,
        token,
      );
      throw Error("Restore returned to setup: " + (task.error || task.phase));
    }
    if (n === 399) throw Error("Restore timeout in " + state.restore?.phase);
  }
  assert.equal((await a("status")).user, null);
  await a("sessions", meta.owner);
  assert.equal(sha(await a(meta.file)), meta.digest);
  assert.equal((await a("admin/cdn")).configured, false);
  const guest = client(s.base);
  await guest("sessions", meta.member);
  const query = "?grant=" + meta.grant;
  const page = await guest("collections/" + meta.album + "/items" + query);
  assert.equal(page.items[0].id, meta.id);
  assert.equal(sha(await guest(meta.file + query)), meta.digest);
  await guest("admin/backups", undefined, "GET", 403);
}
if (mode === "create") await mkdir(dir, { recursive: true });
for (const name of ["plain", "encrypted"]) {
  const s = await server(0, binary);
  try {
    const a = client(s.base);
    const entry = join(dir, name);
    if (mode === "create") {
      const data = await sample(s, a, name === "encrypted");
      await writeFile(entry + ".json", JSON.stringify(data), { flag: "wx" });
      await save(a, data, entry + ".ycb");
    } else {
      const meta = JSON.parse(await readFile(entry + ".json", "utf8"));
      await restore(
        s,
        a,
        meta,
        entry + (mode === "relay" ? ".ycb" : ".return.ycb"),
      );
      if (mode === "relay") await save(a, meta, entry + ".return.ycb");
    }
    console.log("PASS", process.platform, mode, name);
  } finally {
    await s.close();
  }
}
