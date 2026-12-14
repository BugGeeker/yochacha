import { server, client, password, importFile, fixture } from "../support/api.mjs";
import { randomUUID, randomBytes } from "node:crypto";
import assert from "node:assert/strict";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { writeFile, stat, unlink } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
const s = await server(4492);
const a = client(s.base);
const disk = (id) => join(s.data, "objects", id.replaceAll("-", ""));
const gone = async (file) => assert.rejects(stat(file), { code: "ENOENT" });
async function wait(ids, state) {
  for (let n = 0; n < 100; n++) {
    const { items } = await a("jobs");
    if (ids.every((id) => items.some((j) => j.id === id && j.state === state)))
      return items;
    await sleep(150);
  }
  throw Error("等待回收状态超时");
}
try {
  const owner = { username: "test", password: password() };
  await a("setup", { ...owner, token: s.token, encrypted: true });
  await a("sessions", owner);
  await a("vault/verify-recovery", await a("vault/setup", owner));
  const src = fixture(true);
  const ids = [
    await importFile(a, src, "一.mp4", "", "video"),
    await importFile(a, src, "二.mp4", "", "video"),
  ];
  const jobs = await wait(ids, "cleanup");
  await s.stop();
  // 在已停止的隔离实例构造两种数据库提交后的持久状态。
  const db = new DatabaseSync(join(s.data, "library.sqlite"));
  db.exec("PRAGMA foreign_keys=ON");
  const pending = db
    .prepare("SELECT original,replacement,asset FROM cleanup_tasks")
    .all();
  assert.equal(pending.length, 2);
  for (const row of pending) {
    assert(ids.includes(row.asset));
    db.prepare("DELETE FROM variants WHERE id=? AND purpose='original'").run(
      row.original,
    );
  }
  await unlink(disk(pending[1].original));
  const staged = randomUUID(),
    unrelated = randomUUID();
  await writeFile(disk(staged), randomBytes(90));
  await writeFile(disk(unrelated), randomBytes(90));
  db.prepare("INSERT INTO staging VALUES(?)").run(staged);
  db.close();
  await s.restart();
  await gone(disk(staged));
  await stat(disk(unrelated));
  await a("sessions", owner);
  await wait(ids, "waiting");
  for (const row of pending) {
    const p = "assets/" + row.asset;
    const v = (await a(p + "/playback")).items.find(
      (v) => v.id === row.replacement,
    );
    assert.equal((await a(p + "/variants/" + v.id)).length, v.size);
  }
  for (const j of jobs) await a("job-batches/" + j.batch + "/reauthorize", {});
  await wait(ids, "done");
  for (const row of pending) await gone(disk(row.original));
  await stat(disk(unrelated));
  console.log(
    "PASS recovery at DB retirement and after unlink, unregistered objects untouched",
  );
} finally {
  await s.close();
}
