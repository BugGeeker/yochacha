// Exercise the real limits, including reads before the background sweep.
import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { backupTask, server, client, password } from "../support/api.mjs";

Object.assign(process.env, {
  YOCHACHA_FPK: "1",
  TRIM_APPDEST: process.cwd(),
  TRIM_API_TOKEN: "",
});
const s = await server(0);
let db;
try {
  const a = client(s.base);
  const login = { username: "owner", password: password() };
  await a("setup", { ...login, locale: "en-US", encrypted: false });
  await a("sessions", login);
  const path = join(s.data, "library.sqlite");
  db = new DatabaseSync(path);
  db.exec(`PRAGMA busy_timeout=5000;
    BEGIN IMMEDIATE;
    WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<501)
    INSERT INTO fnos_tasks(id,owner,request,created,state,total,expires)
      SELECT 't'||i,id,'r'||i,i,'done',1,0 FROM seq CROSS JOIN users;
    INSERT INTO imports(id,owner,request,created,state,expires,fnos_task)
      SELECT 'b'||id,owner,id,created,'committed',0,id FROM fnos_tasks WHERE id IN ('t1','t501');
    INSERT INTO imports(id,owner,request,created,state,expires) SELECT 'b',id,'local',1,'committed',0 FROM users;
    WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<51025)
    INSERT INTO assets(id,owner,batch,name,title,kind,grouping,position,created,visible,original_size)
      SELECT 'p'||i,id,CASE i WHEN 1 THEN 'bt501' WHEN 51025 THEN 'bt1' ELSE 'b' END,'pic','pic','image','',i,1,1,10 FROM seq CROSS JOIN users;
    INSERT INTO fnos_items(asset,task,ordinal,root,path,stamp,submitted)
      VALUES('p1','t501',0,'','','',1),('p51025','t1',0,'','','',1);
    INSERT INTO jobs(asset,state,updated,notice)
      SELECT id,'done',1,CASE WHEN position IN (1,1026) THEN '保留原件' END FROM assets ORDER BY position;
    COMMIT;`);
  async function check() {
    const last = await a("jobs?history=true&offset=49999");
    assert.equal(last.total, 50000);
    assert.equal(last.items.length, 1);
    assert.equal(last.items[0].id, "p1026");
    assert.equal((await a("jobs?history=true&limit=1")).items[0].id, "p51025");
    const notices = await a("jobs?history=true&notices=true");
    assert.equal(notices.notices, 1);
    assert.deepEqual(
      notices.items.map((x) => x.id),
      ["p1026"],
    );
    if (process.platform !== "win32") {
      const latest = (await a("fnos/imports?history=true")).items[0];
      assert.equal(latest.id, "t501");
      assert.equal(latest.progress.completed, 1);
      assert.equal(latest.progress.unavailable, 0);
      const end = await a("fnos/imports?history=true&offset=499");
      assert.deepEqual(
        end.items.map((x) => x.id),
        ["t2"],
      );
      assert.equal(end.more, false);
      assert.equal((await a("fnos/imports?offset=500")).items.length, 0);
    }
  }
  await check();
  db.close();
  db = undefined;
  // Restore an oversized snapshot before the first periodic sweep. Only
  // the new active generation should be trimmed, even without a restart.
  const proof = { password: login.password };
  const { taskId } = await a("admin/backups", {
    ...proof,
    mode: "server",
    plain: true,
  });
  for (let i = 0; i < 400; i++) {
    if ((await backupTask(a, taskId)).phase === "ready") break;
    await sleep(100);
  }
  const plan = await a("admin/restores/preview", {
    ...proof,
    source: taskId,
    server: true,
  });
  await a("admin/restores/" + plan.id + "/start", {
    ...proof,
    confirm: true,
    admin: login.username,
    adminPassword: login.password,
  });
  for (let i = 0; i < 400; i++) {
    await sleep(100);
    if (!(await a("status")).maintenance) break;
  }
  await a("sessions", login);
  assert.equal((await a("admin/backups")).libraries[0].id, "base");
  const dir = (await readdir(s.data)).find((f) => f.startsWith("library-"));
  const active = join(s.data, dir, "library.sqlite");
  db = new DatabaseSync(active);
  db.exec("PRAGMA busy_timeout=5000");
  const stats = db.prepare(`SELECT (SELECT count(*) FROM jobs) jobs,
      (SELECT count(*) FROM assets) assets,(SELECT count(*) FROM fnos_items) retired,
      (SELECT count(*) FROM fnos_tasks WHERE retired=0) imports`);
  for (let i = 0; i < 200 && stats.get().retired; i++) await sleep(50);
  assert.deepEqual(
    { ...stats.get() },
    { jobs: 50000, assets: 51025, retired: 0, imports: 500 },
  );
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  await check();
  assert.equal(
    db.prepare("SELECT submitted FROM fnos_summary WHERE task='t501'").get()
      .submitted,
    1,
  );
  db.close();
  db = new DatabaseSync(path, { readOnly: true });
  assert.equal(db.prepare("SELECT count(*) n FROM jobs").get().n, 51025);
  db.close();
  db = undefined;
  await s.restart();
  await a("sessions", login);
  await check();
  db = new DatabaseSync(active);
  db.exec(
    "PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; DELETE FROM assets WHERE id='p1'",
  );
  if (process.platform !== "win32") {
    const removed = (await a("fnos/imports?history=true")).items[0];
    assert.equal(removed.submitted, 1);
    assert.equal(removed.progress.completed, 0);
    assert.equal(removed.progress.unavailable, 1);
    assert.equal(removed.batches.length, 0);
  }
  console.log(
    "PASS per-user history limits, tied timestamps, notices, restore, restart and independent fnOS statistics",
  );
} finally {
  db?.close();
  await s.close();
}
