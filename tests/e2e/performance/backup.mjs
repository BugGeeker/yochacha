// Synthetic object inventory in a disposable service, never an existing gallery.
import { server, client } from "../support/api.mjs";
import { DatabaseSync } from "node:sqlite";
import {
  mkdirSync,
  writeFileSync,
  linkSync,
  unlinkSync,
  existsSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { hash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
const [binary, filter = "", rounds = "3"] = process.argv.slice(2);
const login = { username: "bench", password: "Bench-2026-isolated!" };
const backupPassword = "Fixture-only-2026!";
const admin = "admin/backups";
function populate(data, count, size) {
  const db = new DatabaseSync(join(data, "library.sqlite"));
  db.exec("PRAGMA busy_timeout=5000; BEGIN IMMEDIATE");
  const { id } = db.prepare("SELECT id FROM users WHERE admin=1").get();
  db.prepare(
    "INSERT INTO imports(id,owner,request,created,state) VALUES('b',?,'fixture',1,'committed')",
  ).run(id);
  const asset = db.prepare(
    "INSERT INTO assets(id,owner,batch,name,title,kind,grouping,position,created,original_size) VALUES(?,?,'b','test.png','test','image','',?,1,?)",
  );
  const variant = db.prepare(
    "INSERT INTO variants(id,asset,purpose,mime,size) VALUES(?,?,'original','image/png',?)",
  );
  const bytes = Buffer.alloc(size, hash("sha256", "yochacha-2026", "buffer"));
  for (let i = 0; i < count; i++) {
    const key = hash("sha256", "fixture" + i).slice(0, 32);
    const uuid = key.replace(/(.{8})(.{4})(.{4})(.{4})(.*)/, "$1-$2-$3-$4-$5");
    const dir = join(data, "objects", key.slice(0, 3));
    mkdirSync(dir, { recursive: true });
    bytes.writeUInt32LE(i);
    writeFileSync(join(dir, key), bytes);
    asset.run(uuid, id, i, size);
    variant.run(uuid, uuid, size);
  }
  db.exec("COMMIT");
  db.close();
}
for (const [kind, count, size] of [
  ["small", 16384, 65536],
  ["large", 4, 256 << 20],
]) {
  for (const encrypted of [false, true]) {
    const group = kind + (encrypted ? "-sealed" : "-plain");
    if (!group.includes(filter)) continue;
    const s = await server(0, resolve(binary)),
      a = client(s.base);
    try {
      await a("setup", { locale: "en-US", ...login, encrypted: false });
      await a("sessions", login);
      populate(s.data, count, size);
      const db = new DatabaseSync(join(s.data, "transfers/control.sqlite"), {
        readOnly: true,
      });
      db.exec("PRAGMA busy_timeout=5000");
      const query = db.prepare("SELECT phase,error FROM tasks WHERE id=?");
      for (let run = 0; run <= Number(rounds); run++) {
        let rss = 0;
        const { taskId } = await a(admin, {
          mode: "server",
          password: login.password,
          ...(encrypted ? { backupPassword } : { plain: true }),
        });
        const start = performance.now();
        while (true) {
          rss = Math.max(
            rss,
            Number(
              execFileSync("ps", ["-o", "rss=", "-p", String(s.pid)], {
                encoding: "utf8",
              }),
            ),
          );
          const task = query.get(taskId);
          if (task.phase === "ready") break;
          if (task.error || performance.now() - start > 240000)
            throw Error(JSON.stringify(task));
          await sleep(25);
        }
        console.error("RUN", JSON.stringify({ group, run, rssKiB: rss }));
        const file = join(s.data, "backups", taskId + ".ycb");
        if (process.env.BENCH_SAVE && run === 0) {
          const path = join(process.env.BENCH_SAVE, group + ".ycb");
          if (!existsSync(path)) linkSync(file, path);
        }
        unlinkSync(file);
      }
      db.close();
    } finally {
      await s.close();
    }
  }
}
