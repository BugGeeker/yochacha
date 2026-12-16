import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import {
  client,
  fixture,
  importFile,
  password,
  server,
} from "../support/api.mjs";

// The origin behind the HTTPS proxy also speaks HTTP. The client forwards
// cookies explicitly so the same flow exercises both server cookie policies.
const day = 86400;
for (const secure of [false, true]) {
  for (const encrypted of [false, true]) {
    const s = await server(0, undefined, secure);
    const a = client(s.base),
      b = client(s.base);
    const creds = { username: "owner", password: password() };
    const db = new DatabaseSync(join(s.data, "library.sqlite"));
    const rows = () =>
      db
        .prepare(
          "SELECT remembered,expires-issued AS ttl,sealed_master IS NOT NULL AS sealed FROM login_sessions ORDER BY remembered",
        )
        .all();
    try {
      await a("setup", { ...creds, encrypted, locale: "zh-CN" });
      await a("sessions", { ...creds, rememberMe: true });
      if (encrypted) {
        const recovery = await a("vault/setup", creds);
        assert.equal(rows().length, 0);
        // A failed session write must leave verification pending and retryable.
        db.exec(`CREATE TRIGGER fail_issue BEFORE INSERT ON login_sessions
          BEGIN SELECT RAISE(ABORT, 'fixture'); END`);
        await a("vault/verify-recovery", recovery, "POST", 500);
        assert.equal(
          db.prepare("SELECT verified FROM users").get().verified,
          0,
        );
        assert.equal((await a("status")).user.step, "verify_recovery");
        db.exec("DROP TRIGGER fail_issue");
        await a("vault/verify-recovery", recovery);
      }
      const remembered = (await a("status")).user;
      const standard = await b("sessions", creds);
      assert.equal(remembered.rememberMe, true);
      assert.equal(standard.rememberMe, false);
      assert.deepEqual(
        rows().map((r) => [r.remembered, r.ttl, r.sealed]),
        [
          [0, 7 * day, +encrypted],
          [1, 365 * day, +encrypted],
        ],
      );
      const src = fixture();
      const asset = await importFile(a, src, "session.png", "new:session");
      const path = "assets/" + asset;
      const file = path + "/variants/" + (await a(path + "/playback")).id;
      const bytes = await a(file);
      assert.ok(bytes.length > 0);
      // Simulate six days of inactivity without depending on the wall clock.
      db.exec("PRAGMA busy_timeout=5000");
      db.prepare(
        "UPDATE login_sessions SET issued=issued-?, expires=expires-?",
      ).run(6 * day, 6 * day);
      remembered.expiresAt -= 6 * day;
      standard.expiresAt -= 6 * day;
      await s.restart();
      // Do not sign in again, including before the first media request.
      assert.deepEqual(await b(file), bytes);
      assert.deepEqual((await a("status")).user, remembered);
      assert.deepEqual(await a(file), bytes);
      assert.deepEqual((await b("status")).user, standard);
      const renew = "sessions/current/renew";
      await b(renew, { sessionId: standard.sessionId }, "POST", 403);
      await a(renew, { sessionId: standard.sessionId }, "POST", 403);
      const next = await a(renew, { sessionId: remembered.sessionId });
      assert.ok(next.expiresAt > remembered.expiresAt);
      assert.equal((await b("status")).user.expiresAt, standard.expiresAt);
      await s.restart();
      assert.deepEqual((await a("status")).user, next);
      // Logout must delete a record even if this browser has not restored it.
      await b("sessions/current", undefined, "DELETE");
      assert.equal(rows().length, 1);
      await s.restart();
      assert.deepEqual(await a(file), bytes);
      await b("sessions", creds);
      await a("vault/lock", {});
      assert.equal(rows().length, 0);
      await s.restart();
      for (const browser of [a, b]) await browser(file, undefined, "GET", 401);
      await a("sessions", { ...creds, rememberMe: true });
      db.exec("UPDATE login_sessions SET expires=unixepoch()");
      await s.restart();
      await a(renew, { sessionId: next.sessionId }, "POST", 401);
      assert.equal((await a("status")).user, null);
      if (encrypted) {
        await b("sessions", creds);
        db.exec("UPDATE login_sessions SET sealed_master=zeroblob(72)");
        await s.restart();
        await b(file, undefined, "GET", 401);
      }
      console.log("sessions passed", { secure, encrypted });
    } finally {
      db.close();
      await s.close();
    }
  }
}
