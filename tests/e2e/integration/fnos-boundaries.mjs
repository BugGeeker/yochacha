// Real loopback server, generated video, private SQLite database and media tree.
// Run separately from the short suite: node tests/e2e/integration/fnos-boundaries.mjs
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, writeFile, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { client, server, password } from "../support/api.mjs";

const video = execFileSync("ffmpeg", [
  "-v",
  "error",
  "-f",
  "lavfi",
  "-i",
  "testsrc2=size=64x64:duration=0.3:rate=10",
  "-c:v",
  "mpeg4",
  "-q:v",
  "5",
  "-movflags",
  "frag_keyframe+empty_moov",
  "-f",
  "mp4",
  "pipe:1",
]);
function check(t) {
  for (const part of [t, ...t.batches]) {
    const p = part.progress;
    assert.equal(
      Object.values(p).reduce((a, b) => a + b, 0),
      part.total,
    );
    assert.equal(
      p.queued + p.processing + p.completed + p.job_failed + p.waiting,
      part.submitted,
    );
  }
  assert.equal(
    t.batches.reduce((n, b) => n + b.total, 0),
    t.total,
  );
}
async function run(total) {
  const root = await mkdtemp(join(tmpdir(), "yo-boundary-"));
  Object.assign(process.env, {
    YOCHACHA_FPK: "1",
    TRIM_APPDEST: root,
    TRIM_DATA_ACCESSIBLE_PATHS: root,
    TRIM_API_TOKEN: "",
  });
  const s = await server(0);
  let db;
  try {
    const a = client(s.base),
      login = { username: "admin", password: password() };
    await a("setup", { locale: "zh-CN", encrypted: false, ...login });
    await a("sessions", login);
    const names = Array.from(
      { length: total },
      (_, i) =>
        "album/" +
        (i < 5000 ? "a" : "b") +
        "/" +
        String(i % 5000).padStart(5, "0") +
        ".mp4",
    );
    for (const dir of ["a", "b"])
      await mkdir(join(root, "album", dir), { recursive: true });
    for (let i = 0; i < total; i += 64)
      await Promise.all(
        names
          .slice(i, i + 64)
          .map((path) => writeFile(join(root, path), video)),
      );
    const source = (await a("fnos/roots")).items[0].source;
    const scan = await a("fnos/scans", {
      items: [{ ...source, path: "album" }],
    });
    assert.equal(scan.total, total);
    const files = [...scan.items];
    while (files.length < total)
      files.push(
        ...(await a("fnos/scans/" + scan.id + "?offset=" + files.length)).items,
      );
    const index = new Map(files.map((f, i) => [f.folder + "/" + f.name, i]));
    const request = {
      request: scan.id,
      scan: scan.id,
      order: names.map((n) => index.get(n)),
      processing: { video: { format: "h264", quality: "small" } },
      destinations: ["album/a", "album/b"].map((folder) => ({
        folder,
        group: "new:bulk",
      })),
    };
    const connect = () => {
      db = new DatabaseSync(join(s.data, "library.sqlite"));
      db.exec("PRAGMA busy_timeout=15000");
    };
    connect();
    if (total === 9258)
      db.exec(`CREATE TRIGGER interrupt BEFORE UPDATE OF original_size ON assets
 WHEN (SELECT ordinal FROM fnos_items WHERE asset=NEW.id)=7143
 BEGIN SELECT RAISE(ABORT,'isolated interruption'); END;`);
    const { id } = await a("fnos/imports", request);
    const url = "fnos/imports/" + id;
    assert.equal((await a("fnos/imports", request)).id, id);
    const status = async () => {
      const t = (await a("fnos/imports")).items.find((t) => t.id === id);
      check(t);
      return t;
    };
    let concurrent = false;
    async function untilStopped() {
      const end = Date.now() + 900000;
      let last = -1;
      while (Date.now() < end) {
        const t = await status();
        const k = Math.floor((t.submitted + t.copied) / 1000);
        if (k !== last)
          console.log(
            total,
            t.state,
            t.submitted,
            t.copied,
            t.progress.completed,
          );
        last = k;
        if (t.submitted === 5000 && t.copied > 0 && t.progress.processing)
          concurrent = true;
        if (t.state !== "running") return t;
        await sleep(300);
      }
      throw Error("timeout");
    }
    const ids = () =>
      db
        .prepare(
          "SELECT v.id FROM variants v JOIN fnos_items f ON f.asset=v.asset WHERE f.submitted=0 AND v.purpose='source' ORDER BY f.ordinal",
        )
        .all()
        .map((r) => r.id);
    let saved = [];
    if (total === 9258) {
      for (let i = 0; i < 200 && (await status()).copied < 5; i++)
        await sleep(50);
      await a(url + "/pause", {});
      const paused = await status();
      assert.equal(paused.state, "paused");
      const snapshot = ids();
      assert.ok(snapshot.length > 0);
      await sleep(200);
      assert.deepEqual(ids(), snapshot);
      await a(url + "/authorize", {});
      const blocked = await untilStopped();
      assert.equal(blocked.state, "blocked");
      assert.equal(blocked.cause, "database");
      assert.equal(blocked.submitted, 5000);
      assert.equal(blocked.copied, 2143);
      assert.equal(blocked.progress.pending, 2115);
      assert.equal(concurrent, true);
      assert.ok(blocked.progress.completed > 0);
      assert.equal((await a("jobs?grouped=true&separate_fnos=true")).total, 0);
      assert.equal((await a("jobs?grouped=true")).total, 1);
      saved = ids();
      assert.equal(saved.length, 2143);
      // Capture source IDs inside the commit before the scheduler can
      // legitimately replace any of them with transcoded versions.
      db.exec(`DROP TRIGGER interrupt;
        CREATE TABLE reused(ordinal INTEGER PRIMARY KEY, source TEXT);
        CREATE TRIGGER audit AFTER UPDATE OF submitted ON fnos_items
        WHEN NEW.ordinal BETWEEN 5000 AND 7142 AND NEW.submitted=1
        BEGIN INSERT INTO reused SELECT NEW.ordinal,id FROM variants
          WHERE asset=NEW.asset AND purpose='source'; END;`);
      assert.ok(
        db
          .prepare(
            "SELECT count(*) n FROM jobs WHERE state='done' AND outcome='transcoded'",
          )
          .get().n > 0,
      );
      db.close();
      db = undefined;
      await s.restart();
      await a("sessions", login);
      connect();
      assert.equal((await status()).cause, "database");
      assert.deepEqual(ids(), saved);
      await Promise.all([a(url + "/authorize", {}), a(url + "/authorize", {})]);
    }
    const t = await untilStopped();
    assert.equal(t.state, "done");
    assert.equal(t.submitted, total);
    assert.equal(t.failed, 0);
    assert.equal(t.progress.job_failed, 0);
    assert.deepEqual(
      t.batches.map((b) => b.total),
      total === 5000 ? [5000] : [5000, total - 5000],
    );
    assert.equal((await a("fnos/imports?history=false")).items[0].id, id);
    assert.equal((await a("fnos/imports?history=true")).items.length, 0);
    const rows = db
      .prepare(
        `SELECT f.ordinal,a.path,i.collection,i.original_position,a.id
 FROM fnos_items f JOIN assets a ON f.asset=a.id JOIN collection_items i ON i.asset=a.id
 WHERE f.task=? ORDER BY f.ordinal`,
      )
      .all(id);
    assert.equal(rows.length, total);
    assert.equal(new Set(rows.map((r) => r.id)).size, total);
    assert.equal(new Set(rows.map((r) => r.collection)).size, 1);
    assert.deepEqual(
      rows.map((r) => r.path),
      names,
    );
    for (const [i, r] of rows.entries()) {
      assert.equal(r.ordinal, i);
      assert.equal(r.original_position, i);
    }
    if (saved.length)
      assert.deepEqual(
        db
          .prepare("SELECT source FROM reused ORDER BY ordinal")
          .all()
          .map((r) => r.source),
        saved,
      );
    for (const i of [0, total - 1])
      assert.deepEqual(await readFile(join(root, names[i])), video);
    console.log("OK", total, t.progress);
  } finally {
    db?.close();
    await s.close();
    await rm(root, { recursive: true, force: true });
  }
}
for (const total of [9258, 5000, 5001])
  if (!process.argv[2] || +process.argv[2] === total) await run(total);
