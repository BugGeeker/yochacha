import {
  backupTask,
  server,
  client,
  fixture,
  password,
  importFile,
} from "../support/api.mjs";
import assert from "node:assert/strict";
import { join } from "node:path";
import {
  copyFile,
  mkdir,
  readdir,
  rmdir,
  writeFile,
  readFile,
} from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
const s = await server(4631);
const a = client(s.base),
  other = client(s.base);
const login = { username: "owner", password: password() };
const proof = { password: login.password };
const prepare = "admin/backups/reset/prepare",
  confirm = "admin/backups/reset/confirm";
const body = { ...proof, phrase: "ERASE ALL DATA" };
const ticket = async () => ({ id: (await a(prepare, body)).id, confirm: true });
try {
  await a(prepare, body, "POST", 401);
  await a("setup", { locale: "en-US", ...login, encrypted: true });
  await a("sessions", login);
  await a("vault/verify-recovery", await a("vault/setup", login));
  await importFile(a, fixture(), "test.png", "new:Pictures");
  const exp = await a("admin/backups", {
    ...proof,
    mode: "server",
    plain: true,
  });
  for (let i = 0; i < 200; i++) {
    if ((await backupTask(a, exp.taskId)).phase === "ready") break;
    await sleep(100);
  }
  await copyFile(
    join(s.data, "backups", exp.taskId + ".ycb"),
    join(s.data, "backups", password() + ".ycb"),
  );
  async function restoreArchive() {
    const plan = await a("admin/restores/preview", {
      ...proof,
      source: exp.taskId,
      server: true,
    });
    await a("admin/restores/" + plan.id + "/start", {
      ...proof,
      confirm: true,
      admin: login.username,
      adminPassword: login.password,
    });
    for (let i = 0; i < 200; i++) {
      await sleep(100);
      if (!(await a("status")).maintenance) break;
    }
    await a("sessions", login);
    assert((await a("status")).user);
  }
  await restoreArchive();
  assert.deepEqual(
    (await a("admin/backups")).libraries.map((lib) => lib.id),
    ["base"],
  );
  // Retire a non-base directory without restarting the service. Background
  // workers may still hold clones of the previous generation's store.
  await restoreArchive();
  const retired = (await a("admin/backups")).libraries.find(
    (lib) => lib.id !== "base",
  );
  assert(retired);
  await a("admin/libraries/" + retired.id + "/remove", {
    ...proof,
    confirm: retired.id,
  });
  assert(
    !(await readdir(join(s.data, "objects"))).includes("library-" + retired.id),
  );
  console.log(
    "PASS removed retired library after two restores without restart",
  );
  await other("sessions", login);
  assert.equal((await a("admin/backups")).libraries.length, 1);
  const sentinels = ["", "backups", "objects", "transfers"].map((dir) =>
    join(s.data, dir, "other.txt"),
  );
  for (const path of sentinels) await writeFile(path, "keep");
  await a(prepare, { ...proof, phrase: "ERASE ALL DATA " }, "POST", 400);
  await a(prepare, { ...body, password: password() }, "POST", 400);
  const invalid = await ticket(),
    valid = await ticket();
  await a(confirm, invalid, "POST", 400);
  await other(confirm, valid, "POST", 400);
  await a(confirm, { ...valid, confirm: false }, "POST", 400);
  assert.equal((await a("collections")).items.length, 1);
  await a(confirm, valid);
  console.log("PASS normal reset of restored encrypted library");
  await a(confirm, valid, "POST", 401);
  assert((await other("status")).setup);
  await s.restart();
  assert((await a("status")).setup);
  for (const path of sentinels)
    assert.equal(await readFile(path, "utf8"), "keep");
  // The directory identity is shared by all libraries and contains no user data.
  assert.deepEqual((await readdir(join(s.data, "backups"))).sort(), [
    ".yochacha-directory",
    "other.txt",
  ]);
  const dirs = (await readdir(join(s.data, "objects"))).filter(
    (f) => f !== "other.txt",
  );
  assert.equal(dirs.length, 1);
  assert.deepEqual(await readdir(join(s.data, "objects", dirs[0])), []);
  await a("setup", { locale: "en-US", ...login, encrypted: false });
  await a("sessions", login);
  assert.equal((await a("collections")).items.length, 0);
  assert.equal((await a("admin/backups")).libraries.length, 0);
  const member = { username: "guest", password: password() };
  const guest = client(s.base);
  await a("admin/users", member);
  await guest("sessions", member);
  member.password = password();
  await guest("me/password", { password: member.password });
  await guest("sessions", member);
  await guest(prepare, body, "POST", 403);
  await guest(confirm, valid, "POST", 403);
  for (const [locale, phrase] of [
    ["zh-CN", "永久清空全部数据"],
    ["zh-TW", "永久清空全部資料"],
    ["ja-JP", "全データを完全に消去"],
    ["ko-KR", "모든 데이터 영구 삭제"],
  ]) {
    await a("me/language", { locale }, "PATCH");
    await a(prepare, body, "POST", 400);
    await a(prepare, { ...proof, phrase });
  }
  await a("me/language", { locale: "en-US" }, "PATCH");
  // Make a registered upload undeletable and exercise recovery on restart.
  const upload = await a("admin/backup-uploads", {
    ...proof,
    size: 100,
    identity: "a".repeat(64),
  });
  const block = join(s.data, "transfers", upload.id + ".part");
  await mkdir(block);
  console.log("Testing intentional cleanup failure (expected HTTP 409)");
  await a(confirm, await ticket(), "POST", 409);
  const paused = await a("status");
  assert(paused.maintenance && paused.resetFailed);
  assert.equal(paused.restore, null);
  // The old session cannot query restore records after its pool has closed.
  await a("admin/restores/" + upload.id, undefined, "GET", 403);
  console.log("PASS maintenance status available, retired session denied");
  await rmdir(block);
  await s.restart();
  assert((await a("status")).setup);
  assert(
    !(await readdir(join(s.data, "transfers"))).some((f) => f.endsWith(".ycb")),
  );
  console.log(
    "PASS reset verification, replay, encrypted restore, scoped deletion, restart recovery",
  );
} finally {
  await s.close();
}
