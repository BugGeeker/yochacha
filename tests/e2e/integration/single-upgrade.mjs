import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
// Pass a pre-upgrade v6 executable. The server always points to a fresh temp volume.
import {
  server,
  client,
  fixture,
  password,
  importFile,
} from "../support/api.mjs";
import { setTimeout as sleep } from "node:timers/promises";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { rename } from "node:fs/promises";
import assert from "node:assert/strict";
const binary = process.argv[2];
if (!binary) throw Error("请指定 v6 服务端可执行文件路径");
const until = async (fn) => {
  for (let i = 0; i < 500; i++) {
    if (await fn()) return;
    await sleep(100);
  }
  throw Error("timeout");
};
for (const encrypted of [false, true]) {
  const s = await server(4443, binary),
    a = client(s.base),
    b = client(s.base);
  try {
    const owner = { username: "owner", password: password() },
      viewer = { username: "viewer", password: password() };
    await a("setup", { ...owner, encrypted });
    await a("sessions", owner);
    if (encrypted)
      await a("vault/verify-recovery", await a("vault/setup", owner));
    await a("admin/users", viewer);
    await b("sessions", viewer);
    viewer.password = password();
    await b("me/password", { password: viewer.password });
    await b("sessions", viewer);
    if (encrypted)
      await b("vault/verify-recovery", await b("vault/setup", viewer));
    const img = await importFile(a, fixture(), "image.png", "new:Legacy");
    const album = (await a("collections")).items[0],
      path = "collections/" + album.id;
    const vid = await importFile(
      a,
      fixture(true),
      "video.mp4",
      "existing:" + album.id,
      "video",
    );
    await a(path + "/tags", { tags: ["旧库"] }, "PUT");
    const share = await a(path + "/shares", { username: viewer.username });
    const before = await a(path);
    const rows = () => {
      const db = new DatabaseSync(join(s.data, "library.sqlite"), {
        readOnly: true,
      });
      try {
        return db
          .prepare(
            "SELECT id,asset,purpose,size FROM variants ORDER BY asset,purpose",
          )
          .all();
      } finally {
        db.close();
      }
    };
    const audit = () =>
      JSON.parse(
        execFileSync(process.execPath, [
          fileURLToPath(
            new URL("../../../scripts/audit-media.mjs", import.meta.url),
          ),
          join(s.data, "library.sqlite"),
        ]),
      );
    const snapshot = rows();
    assert.equal(audit().pendingVerification, 2);
    const selected = [img, vid].map((asset) =>
      ["original", "display", "h264", "av1", "reading"]
        .map((p) => snapshot.find((v) => v.asset === asset && v.purpose === p))
        .find(Boolean),
    );
    const old = snapshot.filter(
      (v) => v.purpose !== "thumb" && !selected.includes(v),
    );
    assert(old.length > 0);
    const url = (v) => "assets/" + v.asset + "/variants/" + v.id;
    const data = await Promise.all(selected.map((v) => a(url(v))));
    const proof = {
      password: owner.password,
      ...(encrypted ? { backupPassword: password() } : {}),
    };
    const { taskId } = await a("admin/backups", {
      mode: "server",
      ...proof,
      ...(!encrypted ? { plain: true } : {}),
    });
    await until(
      async () => (await a("admin/backups/" + taskId)).phase === "ready",
    );
    // Exercise a missing preferred file without altering the backup or any real library.
    const alternate = old[0];
    const preferred = selected.find((x) => x.asset === alternate.asset);
    const alternateData = await a(url(alternate));
    const disk = join(s.data, "objects", preferred.id.replaceAll("-", ""));
    await s.stop();
    await rename(disk, disk + ".held");
    await s.restart();
    await a("sessions", owner);
    await b("sessions", viewer);
    await until(async () => !(await a("jobs")).covers.pending);
    assert.deepEqual(audit().failed, [preferred.asset]);
    assert.equal(rows().find((x) => x.id === alternate.id).purpose, "main");
    assert(rows().some((x) => x.id === preferred.id));
    await a(url(preferred), undefined, "GET", 404);
    assert(
      (await b(url(alternate) + "?grant=" + share.id)).equals(alternateData),
    );
    await s.restart();
    await a("sessions", owner);
    await a("jobs/covers/retry", {});
    await until(async () => !(await a("jobs")).covers.pending);
    assert.deepEqual(audit().failed, [preferred.asset]);
    assert((await a(url(alternate))).equals(alternateData));
    await rename(disk + ".held", disk);
    await a("jobs/covers/retry", {});
    await until(async () => !(await a("jobs")).covers.pending);
    assert.deepEqual(audit().failed, []);
    console.log("PASS verified fallback and restoration after restart", {
      encrypted,
    });
    await s.restart();
    for (const restore of [false, true]) {
      if (restore) {
        const plan = await a("admin/restores/preview", {
          source: taskId,
          server: true,
          ...proof,
        });
        assert.equal(plan.manifest.schema, 6);
        await a("admin/restores/" + plan.id + "/start", {
          ...proof,
          confirm: true,
          admin: owner.username,
          adminPassword: owner.password,
        });
        await until(async () => !(await a("status")).maintenance);
        await s.restart();
      }
      await a("sessions", owner);
      await b("sessions", viewer);
      await until(async () => !(await a("jobs")).covers.pending);
      assert.equal((await a("jobs")).covers.failed, 0);
      const after = await a(path);
      assert.deepEqual(after.tags, before.tags);
      assert.deepEqual(
        after.items.map((i) => i.id),
        before.items.map((i) => i.id),
      );
      for (const [i, v] of selected.entries()) {
        const items = (await a("assets/" + v.asset + "/playback")).items;
        assert.deepEqual(
          items.map((m) => [m.id, m.purpose]),
          [[v.id, "main"]],
        );
        assert((await b(url(v) + "?grant=" + share.id)).equals(data[i]));
      }
      for (const v of old) await a(url(v), undefined, "GET", 404);
      if (!restore) {
        const result = rows();
        assert.equal(audit().pendingVerification, 0);
        assert.deepEqual(result.map((v) => v.purpose).sort(), [
          "main",
          "main",
          "thumb",
          "thumb",
        ]);
        const bytes = (vs) => vs.reduce((sum, v) => sum + v.size, 0);
        console.log(
          "objects before/after",
          snapshot.length,
          result.length,
          "bytes",
          bytes(snapshot),
          bytes(result),
        );
      }
      console.log("PASS v6 migration", { encrypted, restore });
    }
  } finally {
    await s.close();
  }
}
