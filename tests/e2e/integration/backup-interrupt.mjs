// 只在一次性实例中模拟归档、恢复和清理过程被打断。
import {
  backupTask,
  publishedBatch,
  server,
  client,
  fixture,
  password,
} from "../support/api.mjs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { stat, writeFile, readFile, readdir } from "node:fs/promises";
import { hash, randomUUID } from "node:crypto";
import assert from "node:assert/strict";
const s = await server(4452),
  a = client(s.base),
  b = client(s.base);
const login = { username: "curator", password: password() },
  viewer = { username: "member", password: password() };
const admin = "admin/backups",
  control = join(s.data, "transfers", "control.sqlite");
const proof = { password: login.password };
async function waitUntil(fn, interval = 50, timeout = 22500) {
  for (let elapsed = 0; elapsed < timeout; elapsed += interval) {
    if (await fn()) return;
    await sleep(interval);
  }
  throw Error("状态等待超时");
}
let peak = 0;
async function footprint(dir) {
  let total = 0;
  for (const item of await readdir(dir, { withFileTypes: true })) {
    const name = join(dir, item.name);
    if (item.isDirectory()) total += await footprint(name);
    else if (item.isFile()) total += (await stat(name)).size;
  }
  return total;
}
const measure = setInterval(async () => {
  try {
    peak = Math.max(peak, await footprint(join(s.data, "transfers")));
  } catch {
    /* 任务刚刚清理临时目录 */
  }
}, 100);
try {
  await a("setup", { locale: "en-US", ...login, encrypted: false });
  await a("sessions", login);
  await a(
    "admin/settings",
    { hours: 24, encrypted: false, backupRetentionDays: 2 },
    "PATCH",
  );
  await a("admin/users", viewer);
  await b("sessions", viewer);
  viewer.password = password();
  await b("me/password", viewer);
  await b("sessions", viewer);
  await b(admin, undefined, "GET", 403);
  await b(
    admin,
    { mode: "server", plain: true, password: viewer.password },
    "POST",
    403,
  );
  const batch = await a("imports", {
    processing: {},
    request: password(),
    items: [{ name: "暂存.png", kind: "image", group: "" }],
  });
  const body = Buffer.concat([fixture(), Buffer.alloc(80 << 20)]);
  await a("imports/" + batch.id + "/items/" + batch.items[0], body, "PUT");
  // Stop the actual child, not the HTTP task. Lock the next progress
  // update so even a fast release build cannot cross the target phase.
  for (const [target, signal] of [
    ["snapshot", "SIGTERM"],
    ["packing", "SIGKILL"],
  ]) {
    const { taskId } = await a(admin, {
      ...proof,
      mode: "server",
      backupPassword: password(),
    });
    const ledger = new DatabaseSync(control);
    try {
      ledger.exec("PRAGMA busy_timeout=3000");
      const progress = ledger.prepare(
        "SELECT phase,done,total FROM tasks WHERE id=?",
      );
      await waitUntil(() => {
        ledger.exec("BEGIN IMMEDIATE");
        const { phase, done, total } = progress.get(taskId);
        if (
          phase === target &&
          (target === "snapshot" || (done > 0 && total - done >= 33 << 20))
        )
          return true;
        ledger.exec("ROLLBACK");
        assert(
          phase === "snapshot" ||
            (target === "packing" && phase === "packing" && done === 0),
        );
        return false;
      }, 3);
      await waitUntil(async () =>
        (await readdir(join(s.data, "backups"))).includes(taskId + ".part"),
      );
      await s.stop(signal);
    } finally {
      ledger.close();
    }
    await s.restart();
    await a("sessions", login);
    await b("sessions", viewer);
    assert.equal((await backupTask(a, taskId)).phase, "failed");
    for (const dir of ["backups", "transfers", "objects"])
      await waitUntil(
        async () =>
          !(await readdir(join(s.data, dir))).some((f) => f.includes(taskId)),
      );
    assert.equal((await a("imports")).items[0].missing.length, 0);
    console.log("PASS interrupted export", target, signal);
  }
  for (const mode of ["server", "browser"]) {
    const { taskId } = await a(admin, {
      ...proof,
      mode,
      backupPassword: password(),
    });
    const path = admin + "/" + taskId;
    await b(path + "/stop", {}, "POST", 403);
    // A release build can finish the entire archive between two HTTP calls.
    // Hold the next progress write in this disposable DB while stop reads
    // the committed phase. Wait for actual progress and leave a second
    // 32 MiB update ahead of the writer, even with throttling enabled.
    const ledger = new DatabaseSync(control);
    try {
      ledger.exec("PRAGMA busy_timeout=3000");
      const progress = ledger.prepare(
        "SELECT phase,done,total FROM tasks WHERE id=?",
      );
      await waitUntil(() => {
        ledger.exec("BEGIN IMMEDIATE");
        const { phase, done, total } = progress.get(taskId);
        if (mode === "server" && phase === "snapshot") return true;
        if (phase === "packing" && done > 0 && total - done >= 33 << 20)
          return true;
        ledger.exec("ROLLBACK");
        assert(phase === "snapshot" || (phase === "packing" && done === 0));
        return false;
      }, 3);
      await a(path + "/stop", {});
      ledger.exec("ROLLBACK");
    } finally {
      ledger.close();
    }
    await waitUntil(
      async () => (await backupTask(a, taskId)).phase === "cancelled",
    );
    await a(path + "/stop", {}, "POST", 409);
    for (const dir of ["backups", "transfers", "objects"])
      assert(
        !(await readdir(join(s.data, dir))).some((f) => f.includes(taskId)),
      );
    // Simulate a failed unlink. Startup retention should retry without dropping history.
    const dir = join(s.data, mode === "server" ? "backups" : "transfers");
    await writeFile(join(dir, taskId + ".part"), "partial");
    await s.restart();
    await a("sessions", login);
    await b("sessions", viewer);
    await waitUntil(
      async () => !(await readdir(dir)).includes(taskId + ".part"),
    );
    assert.equal((await backupTask(a, taskId)).phase, "cancelled");
    await a(path, undefined, "DELETE");
    assert(!(await a(admin)).items.some((i) => i.id === taskId));
  }
  // A stalled HTTP reader must not let the encoder drain the entire fixture.
  const live = await a(admin, { ...proof, mode: "stream", plain: true });
  const response = await a(
    admin + "/" + live.taskId + "/download",
    undefined,
    "GET",
    200,
    {},
    true,
  );
  const reader = response.body.getReader();
  assert(!(await reader.read()).done);
  await sleep(300);
  assert.equal((await backupTask(a, live.taskId)).phase, "packing");
  await reader.cancel();
  await waitUntil(
    async () => (await backupTask(a, live.taskId)).phase === "failed",
  );
  console.log("PASS slow stream and disconnect");
  const archive = await a(admin, {
    ...proof,
    mode: "server",
    backupPassword: "transfer",
  });
  await a("admin/restores/" + archive.taskId, undefined, "GET", 404);
  await waitUntil(async () =>
    ["packing", "ready"].includes((await backupTask(a, archive.taskId)).phase),
  );
  await a("imports/" + batch.id, undefined, "DELETE");
  await a("collections", { title: "快照后的作品" });
  await waitUntil(
    async () => (await backupTask(a, archive.taskId)).phase === "ready",
  );
  await a(admin + "/" + archive.taskId + "/stop", {}, "POST", 409);
  const formal = join(s.data, "backups", archive.taskId + ".ycb");
  // Model a crash after rename + directory sync but before "ready" commits.
  // The archive must remain discoverable and actually restore successfully.
  const digest = hash("sha256", await readFile(formal));
  await s.stop();
  const journal = new DatabaseSync(control);
  journal
    .prepare("UPDATE tasks SET phase='packing' WHERE id=?")
    .run(archive.taskId);
  journal.close();
  await s.restart();
  await a("sessions", login);
  await b("sessions", viewer);
  assert.equal((await backupTask(a, archive.taskId)).phase, "failed");
  assert((await a(admin)).archives.some((f) => f.id === archive.taskId));
  assert.equal(hash("sha256", await readFile(formal)), digest);
  const plan = async () =>
    a("admin/restores/preview", {
      source: archive.taskId,
      server: true,
      backupPassword: "transfer",
      ...proof,
    });
  const start = async (id) =>
    a("admin/restores/" + id + "/start", {
      ...proof,
      confirm: true,
      admin: login.username,
      adminPassword: login.password,
      backupPassword: "transfer",
    });
  const first = await plan();
  assert.equal(first.manifest.assets, 1);
  await start(first.id);
  await b("gallery", undefined, "GET", 503);
  await b("admin/restores/" + first.id, undefined, "GET", 403);
  async function interruptRestore(id, phases) {
    let phase;
    await waitUntil(async () => {
      phase = (await a("admin/restores/" + id)).phase;
      return phases.includes(phase);
    }, 5);
    await s.stop();
    const ledger = new DatabaseSync(control);
    let staged;
    try {
      staged = ledger
        .prepare("SELECT id FROM libraries WHERE state='staging'")
        .get();
      assert(staged);
      assert.equal(
        ledger.prepare("SELECT id FROM libraries WHERE state='active'").get()
          .id,
        "base",
      );
    } finally {
      ledger.close();
    }
    await s.restart();
    await a("sessions", login);
    assert.equal((await a("collections")).items.length, 1);
    for (const root of [s.data, join(s.data, "objects")]) {
      await assert.rejects(stat(join(root, "library-" + staged.id)), {
        code: "ENOENT",
      });
    }
    assert.equal((await a("admin/restores/" + id)).phase, "failed");
    console.log(
      "PASS interrupted restore during",
      phase,
      "original library active, staging cleaned",
    );
  }
  await interruptRestore(first.id, ["unpacking", "checking"]);
  const checking = await plan();
  await start(checking.id);
  await interruptRestore(checking.id, ["checking"]);
  const other = await plan();
  await start(other.id);
  // This attempt must finish unpacking, checking and switching the 80 MiB
  // fixture. Slow CI runners can spend over 22 s just reaching checking.
  await waitUntil(
    async () => {
      const state = await a("status");
      if (state.maintenance) {
        if (state.restore?.phase === "failed")
          throw Error(state.restore.error ?? "恢复失败");
        return false;
      }
      if (state.user) {
        const restore = await a("admin/restores/" + other.id);
        throw Error(restore.error ?? "恢复后未切换资料库");
      }
      assert(!state.setup);
      return true;
    },
    150,
    90000,
  );
  await s.restart();
  await a("sessions", login);
  assert.equal((await a("collections")).items.length, 0);
  assert.equal((await a("imports")).items[0].missing.length, 0);
  await a("imports/" + batch.id + "/commit", {});
  await publishedBatch(a, batch);
  assert.equal((await a("gallery?view=assets")).items.length, 1);
  const temp = await a(admin, { ...proof, mode: "browser", plain: true });
  await waitUntil(
    async () => (await backupTask(a, temp.taskId)).phase === "ready",
  );
  await s.stop();
  const db = new DatabaseSync(control);
  db.exec("UPDATE tasks SET updated=unixepoch()-3*86400");
  const stillFresh = randomUUID(),
    dir = join(s.data, "transfers");
  db.prepare(
    "INSERT INTO tasks(id,library,owner,kind,phase,updated) SELECT ?,library,owner,'upload','upload',unixepoch()-86400 FROM tasks WHERE id=?",
  ).run(stillFresh, temp.taskId);
  db.close();
  await writeFile(join(dir, stillFresh + ".ycb"), "incomplete");
  await s.restart();
  await a("sessions", login);
  await waitUntil(
    async () => !(await a(admin)).items.some((t) => t.id === temp.taskId),
  );
  await assert.rejects(stat(join(dir, temp.taskId + ".ycb")), {
    code: "ENOENT",
  });
  assert((await stat(formal)).size > 0);
  assert((await stat(join(s.data, "library.sqlite"))).size > 0);
  assert.equal(
    await readFile(join(dir, stillFresh + ".ycb"), "utf8"),
    "incomplete",
  );
  console.log(
    "PASS snapshot while discarding, maintenance ACL, interrupted extraction rollback, committed restart, old library + retention",
  );
} finally {
  clearInterval(measure);
  console.log("peak transfers bytes sampled", peak);
  await s.close();
}
