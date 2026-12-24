// Only the throwaway server's files are rearranged. Run with --load for latency samples.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { hash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, rename, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import {
  backupTask,
  server,
  client,
  password,
  fixture,
  importFile,
} from "../support/api.mjs";
import { objectPath } from "../support/objects.mjs";

const load = process.argv.includes("--load");
// Optional real v13 binary for upgrade, downgrade refusal and old archive tests.
const v13 = process.argv[2] === "--v13" ? process.argv[3] : undefined;
if (process.argv.includes("--v13")) assert(v13);
const s = await server(0, v13);
const a = client(s.base);
const owner = { username: "owner", password: password() };
const media = join(s.data, "objects");
const old = (id) => join(media, id.replaceAll("-", ""));
const control = join(s.data, "transfers", "control.sqlite");
const src = fixture();
function query(path, sql, ...params) {
  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA busy_timeout=5000");
    return db.prepare(sql).all(...params);
  } finally {
    db.close();
  }
}
const state = () =>
  query(control, "SELECT * FROM media_layout_v1 WHERE library='base'")[0];
async function wait(fn) {
  for (let n = 0; n < (load ? 9000 : 1500); n++) {
    if (await fn()) return;
    await sleep(20);
  }
  throw Error("layout timeout: " + JSON.stringify(state()));
}
const inspect = async (file) => {
  const { dev, ino } = await stat(file);
  return { dev, ino, digest: hash("sha256", await readFile(file)) };
};
async function uploadBatch(n) {
  const b = await a("imports", {
    request: randomUUID(),
    processing: {},
    items: Array.from({ length: n }, (_, i) => ({
      kind: "image",
      name: i + ".png",
      group: "",
    })),
  });
  for (const id of b.items)
    await a("imports/" + b.id + "/items/" + id, src, "PUT");
  return b;
}
try {
  await a("setup", { locale: "en-US", ...owner, encrypted: true });
  await a("sessions", owner);
  await a("vault/verify-recovery", await a("vault/setup", owner));
  const asset = await importFile(a, src, "cover.png", "new:layout");
  const main = await a("assets/" + asset + "/playback");
  const route = "assets/" + asset + "/variants/" + main.id;
  const progress = () => {
    const cursor = state().cursor;
    return entries.filter((row) => row.id <= cursor).length;
  };
  const sample = async (label) => {
    const initial = label === "during" ? progress() : 0;
    const times = { gallery: [], download: [], upload: [] };
    const start = performance.now();
    for (let i = 0; i < 30; i++) {
      for (const [key, op] of [
        ["gallery", () => a("gallery?view=assets")],
        ["download", async () => assert.deepEqual(await a(route), src)],
        ["upload", () => uploadBatch(1)],
      ]) {
        const t = performance.now();
        await op();
        times[key].push(performance.now() - t);
      }
      await sleep(40);
    }
    for (const group of Object.values(times)) group.sort((x, y) => x - y);
    console.log(
      JSON.stringify({
        label,
        samples: 30,
        elapsedMs: performance.now() - start,
        p95Ms: Object.fromEntries(
          Object.entries(times).map(([k, v]) => [k, v[28]]),
        ),
        migrated: label === "during" ? progress() - initial : 0,
      }),
    );
  };
  // Keep the uncommitted sources immutable. No decoder work is needed for this batch.
  const batch = await uploadBatch(load ? 1100 : 160);
  if (load) await sample("before");
  const proof = { password: owner.password, backupPassword: password() };
  async function backup() {
    const { taskId } = await a("admin/backups", { mode: "server", ...proof });
    await wait(async () => {
      const task = await backupTask(a, taskId);
      assert.notEqual(task.phase, "failed", task.error);
      return task.phase === "ready";
    });
    return taskId;
  }
  const previous = await backup();
  await s.stop();
  const entries = query(
    join(s.data, "library.sqlite"),
    "SELECT id FROM variants ORDER BY id",
  );
  const stale = join(media, ".yo-snapshot-" + previous + "-abc123");
  const foreign = join(media, ".yo-snapshot-" + randomUUID() + "-abc123");
  await mkdir(stale);
  await mkdir(foreign);
  const sentinel = old(randomUUID());
  await writeFile(sentinel, "untouched");
  for (const row of entries) {
    const file = v13 ? old(row.id) : objectPath(s.data, row.id);
    row.before = await inspect(file);
    if (!v13) await rename(file, old(row.id));
  }
  const library = join(s.data, "library.sqlite");
  if (!v13) {
    query(control, "DELETE FROM media_layout_v1");
    // Recreate the v13 fixture before exercising the subsequent migrations.
    const db = new DatabaseSync(library);
    try {
      db.exec(`DROP TABLE fnos_summary; DROP TRIGGER completed_insert; DROP TRIGGER completed_update; DROP TRIGGER completed_delete;
        DROP INDEX recent_jobs; ALTER TABLE jobs DROP COLUMN history_owner;
        DROP TABLE organize_receipts; DROP INDEX organize_appends; DROP INDEX organize_fnos;
        DROP TRIGGER favorite_album; DROP TRIGGER favorite_account; DROP TRIGGER favorite_member; DROP TRIGGER favorite_revoked;
        DROP VIEW visible_favorites; DROP TABLE favorites; DROP TABLE favorite_folders;
        DROP TABLE fnos_ready;
        ALTER TABLE settings DROP COLUMN auto_hide_gallery;
        ALTER TABLE settings DROP COLUMN clean_import_titles;
        ALTER TABLE settings DROP COLUMN privacy_action;
        DROP TRIGGER revoke_login_sessions;
        DROP TABLE login_sessions;
        DROP TRIGGER publication_attached;
        DROP TRIGGER publication_reordered;
        DROP TRIGGER publication_changed;
        DROP TRIGGER publication_layout;
        DROP VIEW publication_keys;
        DROP VIEW collection_layout;
        DROP INDEX collection_series;
        ALTER TABLE collection_items DROP COLUMN series_position;
        ALTER TABLE jobs DROP COLUMN outcome;
        ALTER TABLE assets DROP COLUMN path;
        ALTER TABLE assets DROP COLUMN pending_manual;
        DROP TABLE pdf_positions;
        DROP INDEX assets_category;
        DROP INDEX collections_category;
        ALTER TABLE collections DROP COLUMN category;
        ALTER TABLE assets DROP COLUMN category;
        ALTER TABLE assets DROP COLUMN publication_year;
        ALTER TABLE assets DROP COLUMN edition;
        ALTER TABLE assets DROP COLUMN pdf_pages;
        ALTER TABLE assets DROP COLUMN pending_album_category;
        ALTER TABLE assets DROP COLUMN pending_key;
        ALTER TABLE assets DROP COLUMN pending_cover;
        ALTER TABLE assets DROP COLUMN pending_audience;
        DROP TABLE library_categories;
        DROP INDEX task_batches;
        ALTER TABLE imports DROP COLUMN title;
        ALTER TABLE imports DROP COLUMN fnos_task;
        DROP TABLE fnos_groups;
        DROP TABLE fnos_items;
        DROP TABLE fnos_tasks;
        ALTER TABLE users DROP COLUMN fnos_import;
        ALTER TABLE users DROP COLUMN fnos_epoch;
        DROP TABLE collection_creators;
        DROP INDEX pending_credit_refs;
        ALTER TABLE assets DROP COLUMN pending_creators;
        DROP TABLE directory_images;
        DROP INDEX studio_issues;
        ALTER TABLE collections DROP COLUMN order_mode;
        ALTER TABLE collections DROP COLUMN issue;
        ALTER TABLE collections ADD COLUMN creator TEXT REFERENCES creators;
        ALTER TABLE collections ADD COLUMN issue INTEGER NOT NULL DEFAULT 0 CHECK(issue>=0);
        CREATE INDEX creator_issues ON collections(owner,creator,issue DESC,created DESC,id DESC);
        ALTER TABLE collections ADD COLUMN order_mode TEXT NOT NULL DEFAULT 'global' CHECK(order_mode IN ('global','manual','original'));
        ALTER TABLE creators DROP COLUMN revision;
        ALTER TABLE studios DROP COLUMN revision;
        DROP INDEX pending_studio_ref;
        ALTER TABLE collections DROP COLUMN studio;
        ALTER TABLE assets DROP COLUMN pending_studio_id;
        ALTER TABLE assets DROP COLUMN pending_studio;
        ALTER TABLE assets DROP COLUMN pending_issue;
        DROP TABLE studios;
        PRAGMA user_version=13;`);
    } finally {
      db.close();
    }
  }
  assert.equal(query(library, "PRAGMA user_version")[0].user_version, 13);
  const restart = async (label) => {
    const t = performance.now();
    await s.restart();
    console.log(JSON.stringify({ label, healthMs: performance.now() - t }));
  };
  await restart("legacy");
  await wait(() => state()?.cursor);
  assert(!existsSync(stale) && existsSync(foreign));
  await s.stop();
  assert.equal(query(library, "PRAGMA user_version")[0].user_version, 30);
  const [legacy] = query(
    library,
    "SELECT count(*) n,count(outcome) classified FROM jobs WHERE state='done'",
  );
  assert(legacy.n > 0);
  assert.equal(legacy.classified, 0);
  if (v13) {
    const result = spawnSync(v13, [], {
      encoding: "utf8",
      timeout: 10000,
      env: {
        ...process.env,
        YOCHACHA_DATA: s.data,
        YOCHACHA_MEDIA: media,
        YOCHACHA_BACKUPS: join(s.data, "backups"),
        YOCHACHA_BIND: "127.0.0.1:0",
      },
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /数据库版本较新/);
  }
  const cursor = state().cursor;
  assert(cursor && cursor < entries.at(-1).id);
  // Crash after rename but before committing the next checkpoint.
  const replay = entries.find((r) => r.id > cursor && existsSync(old(r.id)));
  assert(replay);
  await mkdir(dirname(objectPath(s.data, replay.id)), { recursive: true });
  await rename(old(replay.id), objectPath(s.data, replay.id));
  await restart("mixed");
  await a("sessions", owner);
  assert.deepEqual(await a(route), src);
  if (load) {
    assert(!state().scanned);
    await sample("during");
  }
  const snapshot = await backup();
  const idleStart = performance.now(),
    previousCount = progress();
  await wait(() => state()?.scanned);
  if (load)
    console.log(
      JSON.stringify({
        label: "idle",
        migrated: entries.length - previousCount,
        elapsedMs: performance.now() - idleStart,
      }),
    );
  assert.equal(query(control, "SELECT * FROM media_layout_retry").length, 0);
  for (const { id, before } of entries) {
    assert(!existsSync(old(id)));
    assert.deepEqual(await inspect(objectPath(s.data, id)), before);
  }
  assert.equal(await readFile(sentinel, "utf8"), "untouched");
  await s.stop();
  const done = state();
  await restart("complete");
  await a("sessions", owner);
  assert.deepEqual(state(), done);
  if (load) await sample("after");
  const plan = await a("admin/restores/preview", {
    ...proof,
    server: true,
    source: v13 ? previous : snapshot,
  });
  assert.equal(plan.manifest.schema, v13 ? 13 : 30);
  await a("admin/restores/" + plan.id + "/start", {
    ...proof,
    confirm: true,
    admin: owner.username,
    adminPassword: owner.password,
  });
  await wait(async () => !(await a("status")).maintenance);
  await a("sessions", owner);
  assert.deepEqual(await a(route), src);
  const active = query(
    control,
    "SELECT id FROM libraries WHERE state='active'",
  )[0].id;
  assert.notEqual(active, "base");
  assert.equal(
    query(
      control,
      "SELECT scanned FROM media_layout_v1 WHERE library=?",
      active,
    )[0].scanned,
    1,
  );
  const name = main.id.replaceAll("-", "");
  assert.equal(
    hash(
      "sha256",
      await readFile(join(media, "library-" + active, name.slice(0, 3), name)),
    ),
    entries.find((r) => r.id === main.id).before.digest,
  );
  // Retire a mixed-layout base library across multiple cleanup batches.
  // The active generation contains the same IDs, under its own media root.
  await rename(objectPath(s.data, main.id), old(main.id));
  await a("admin/libraries/base/remove", {
    password: owner.password,
    confirm: "base",
  });
  for (const { id } of entries) {
    assert(!existsSync(old(id)) && !existsSync(objectPath(s.data, id)));
  }
  assert.equal(await readFile(sentinel, "utf8"), "untouched");
  assert(existsSync(foreign));
  assert(!state());
  assert.deepEqual(await a(route), src);
  await a("imports/" + batch.id, undefined, "DELETE");
  console.log(
    "PASS sharded storage, restart, replay, inode preservation, encrypted restore",
    entries.length,
  );
} finally {
  await s.close();
}
