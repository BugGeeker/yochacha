// Restore BENCH_SAVE fixtures in a new installation and compare every object.
import { server, client } from "../support/api.mjs";
import { DatabaseSync } from "node:sqlite";
import { linkSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { hash, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
const [binary, sourceDir, filter = ""] = process.argv.slice(2);
const login = { username: "bench", password: "Bench-2026-isolated!" };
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
      const source = randomUUID(),
        proof = {
          password: login.password,
          ...(encrypted ? { backupPassword: "Fixture-only-2026!" } : {}),
        };
      linkSync(
        join(sourceDir, group + ".ycb"),
        join(s.data, "backups", source + ".ycb"),
      );
      const { id } = await a("admin/restores/preview", {
        ...proof,
        source,
        server: true,
      });
      await a("admin/restores/" + id + "/start", {
        ...proof,
        confirm: true,
        admin: login.username,
        adminPassword: login.password,
      });
      const db = new DatabaseSync(join(s.data, "transfers/control.sqlite"), {
        readOnly: true,
      });
      db.exec("PRAGMA busy_timeout=5000");
      const query = db.prepare("SELECT phase,error FROM tasks WHERE id=?");
      for (let i = 0; i < 6000; i++) {
        const task = query.get(id);
        if (task.phase === "done") break;
        if (task.error || i === 5999) throw Error(JSON.stringify(task));
        await sleep(100);
      }
      const dir =
        "library-" +
        db.prepare("SELECT id FROM libraries WHERE state='active'").get().id;
      db.close();
      await a("sessions", login);
      const restored = new DatabaseSync(join(s.data, dir, "library.sqlite"), {
        readOnly: true,
      });
      const rows = new Map(
        restored
          .prepare("SELECT id,size FROM variants")
          .all()
          .map((r) => [r.id.replaceAll("-", ""), r.size]),
      );
      restored.close();
      assert.equal(rows.size, count);
      const bytes = Buffer.alloc(
        size,
        hash("sha256", "yochacha-2026", "buffer"),
      );
      for (let i = 0; i < count; i++) {
        const key = hash("sha256", "fixture" + i).slice(0, 32);
        assert.equal(rows.get(key), size);
        bytes.writeUInt32LE(i);
        const file = readFileSync(
          join(s.data, "objects", dir, key.slice(0, 3), key),
        );
        assert.equal(file.length, size);
        assert.equal(hash("sha256", file), hash("sha256", bytes));
      }
      console.log("PASS", group, count, "files");
    } finally {
      await s.close();
    }
  }
}
