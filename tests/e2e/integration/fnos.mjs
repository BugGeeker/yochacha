import { pdf } from "../support/pdf.mjs";
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  writeFile,
  rename,
  symlink,
  rm,
  readFile,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import { client, server, fixture, password } from "../support/api.mjs";

async function until(get, ready) {
  for (let i = 0; i < 400; i++) {
    const value = await get();
    if (ready(value)) return value;
    await sleep(75);
  }
  throw Error("fnOS task timed out: " + JSON.stringify(await get()));
}
async function run(encrypted) {
  const dir = await mkdtemp(join(tmpdir(), "yo-fnos-"));
  const folder = join(dir, "相册");
  await mkdir(folder);
  const bytes = fixture();
  await writeFile(join(folder, "1.png"), bytes);
  await writeFile(join(folder, "2.png"), bytes);
  await writeFile(join(folder, "3.mp4"), fixture(true));
  await writeFile(join(folder, "notes.txt"), "ignored");
  await symlink(dir, join(folder, "link"));
  Object.assign(process.env, {
    YOCHACHA_FPK: "1",
    YOCHACHA_FPK_IPV6: encrypted ? "1" : "0",
    TRIM_APPDEST: dir,
    TRIM_API_TOKEN: "",
    TRIM_DATA_ACCESSIBLE_PATHS: dir,
  });
  const s = await server(0);
  try {
    const a = client(s.base),
      b = client(s.base);
    const owner = { username: "owner", password: password() },
      member = { username: "reader", password: password() };
    async function init(req, creds) {
      if (!encrypted) return;
      const { recovery } = await req("vault/setup", creds);
      await req("vault/verify-recovery", { recovery });
    }
    await a("setup", { ...owner, locale: "zh-CN", encrypted });
    await a("sessions", owner);
    await init(a, owner);
    await a("admin/users", member);
    await b("sessions", member);
    member.password = password();
    await b("me/password", { password: member.password });
    await b("sessions", member);
    await init(b, member);
    assert.equal((await a("status")).fpkIpv6Requested, encrypted);
    assert.equal((await b("status")).fpkIpv6Requested, undefined);
    const id = (await a("admin/users")).items.find((u) => !u.admin).id;
    const set = (enabled) =>
      a(
        "admin/users/" + id + "/fnos-import",
        { enabled, username: member.username },
        "PUT",
      );
    assert.equal((await b("status")).fnosImport, false);
    await b("fnos/roots", undefined, "GET", 403);
    await a(
      "admin/users/" + id + "/fnos-import",
      { enabled: true, username: "stale" },
      "PUT",
      409,
    );
    await set(true);
    assert.equal((await b("status")).fnosImport, true);
    const source = (await b("fnos/roots")).items[0].source;
    const list = { source, offset: 0 };
    await a("fnos/list", list, "POST", 403);
    await b(
      "fnos/list",
      { ...list, source: { ...source, path: "../outside" } },
      "POST",
      400,
    );
    await b(
      "fnos/list",
      { ...list, source: { ...source, path: "相册/link" } },
      "POST",
      403,
    );
    const sub = (await b("fnos/list", list)).items[0].source;
    const files = await b("fnos/list", { source: sub, offset: 0 });
    assert.equal(files.total, 4);
    const scan = () => b("fnos/scans", { items: [sub, files.items[0].source] });
    const preview = await scan();
    assert.equal(preview.total, 3);
    assert.equal(preview.skipped, 1);
    const unavailable = await a(
      "fnos/scans/" + preview.id + "?offset=0",
      undefined,
      "GET",
      404,
      { "accept-language": "zh-CN" },
    );
    assert.equal(unavailable.message, "扫描结果已失效，请重新选择目录并扫描");
    const start = (scan) => ({
      request: randomUUID(),
      scan: scan.id,
      processing: {},
      destinations: [{ folder: "相册", group: "new:测试" }],
      order: scan.items.map((_, i) => i),
    });
    const mismatch = await b(
      "fnos/imports",
      { ...start(preview), destinations: [] },
      "POST",
      400,
    );
    assert.equal(mismatch.code, "invalid");
    const request = start(preview);
    request.destinations[0].catalog = { albumCategory: "comic" };
    await rename(join(folder, "2.png"), join(dir, "saved"));
    const task = await b("fnos/imports", request);
    assert.equal((await b("fnos/imports", request)).id, task.id);
    await b("sessions/current", undefined, "DELETE");
    await b("sessions", member);
    const tasks = async () => (await b("fnos/imports")).items;
    const status = async () => (await tasks()).find((t) => t.id === task.id);
    const result = await until(status, (t) => t.state !== "running");
    assert.equal(result.state, "partial", JSON.stringify(result));
    assert.equal(result.submitted, 2);
    assert.equal((await b("imports")).total, 0);
    const url = "fnos/imports/" + task.id;
    assert.equal((await b("fnos/imports?history=false")).items[0].id, task.id);
    const failed = (await b(url)).items[0];
    await b(url + "/retry", { asset: failed.asset }, "POST", 409);
    assert.equal(failed.path, "相册/2.png");
    const album = (
      await until(
        () => b("collections"),
        (g) => g.items.length > 0,
      )
    ).items[0];
    // Expand sharing after the first commit and before a failed item is retried.
    const share = await b("collections/" + album.id + "/shares", {
      username: owner.username,
    });
    await rename(join(dir, "saved"), join(folder, "2.png"));
    await b(url + "/retry", { asset: failed.asset });
    assert.equal((await until(status, (t) => t.state === "done")).submitted, 3);
    // The video can still be queued after the final image was submitted.
    await until(status, (t) => t.progress.completed === 3);
    assert.equal((await b("fnos/imports?history=true")).items[0].id, task.id);
    assert.equal((await b("fnos/imports?history=false")).items.length, 0);
    const gallery = await until(
      () => b("gallery"),
      (g) => g.items[0]?.count === 3,
    );
    assert.equal(gallery.items.length, 1);
    assert.deepEqual(
      (await b("collections/" + album.id)).items.map((i) => i.filename),
      preview.items.map((i) => i.name),
    );
    const sharedPath = "assets/" + failed.asset;
    const query = "?grant=" + share.id;
    const version = await a(sharedPath + "/playback" + query);
    assert.deepEqual(
      await a(sharedPath + "/variants/" + version.id + query),
      bytes,
    );
    assert.deepEqual(await readFile(join(folder, "1.png")), bytes);
    // A same-name replacement must not enter the library on the original consent.
    const replaced = await b("fnos/scans", { items: [files.items[0].source] });
    await rename(join(folder, "1.png"), join(dir, "first-original"));
    await writeFile(join(folder, "1.png"), bytes);
    const changed = await b("fnos/imports", {
      ...start(replaced),
      destinations: [{ folder: "", group: "" }],
    });
    await until(tasks, (rows) =>
      rows.some(
        (t) => t.id === changed.id && t.state === "partial" && !t.submitted,
      ),
    );
    const replacedUrl = "fnos/imports/" + changed.id;
    assert.equal(
      (await b(replacedUrl)).items[0].reason,
      "源文件已变更或不可读",
    );
    await b(replacedUrl, undefined, "DELETE");
    const staleScan = await scan();
    const next = await scan();
    await rename(folder, join(dir, "moved"));
    const allFailed = await b("fnos/imports", start(next));
    await until(
      tasks,
      (rows) => rows.find((t) => t.id === allFailed.id)?.cause === "source",
    );
    await set(false);
    await b("fnos/roots", undefined, "GET", 403);
    await b("fnos/list", list, "POST", 403);
    await b(url + "/retry", { asset: failed.asset }, "POST", 403);
    const historyPath = async (api) =>
      (await api("jobs?history=true")).items.find((j) => j.id === failed.asset)
        ?.path;
    assert.equal(await historyPath(b), "相册/2.png");
    assert.equal(await historyPath(a), undefined);
    await s.restart();
    await b("sessions", member);
    await a("sessions", owner);
    assert.equal(await historyPath(b), "相册/2.png");
    await b("fnos/roots", undefined, "GET", 403);
    await set(true);
    await b("fnos/list", list, "POST", 403);
    await b("fnos/imports", start(staleScan), "POST", 404);
    assert.equal(
      (await tasks()).find((t) => t.id === allFailed.id).state,
      "cancelled",
    );
    assert.equal((await b("gallery")).items[0].count, 3);
    // Revoke during an active transfer. Local uploads must remain resumable.
    await rename(join(dir, "moved"), folder);
    await Promise.all(
      Array.from({ length: 100 }, (_, i) =>
        writeFile(join(folder, `img${i}.png`), bytes),
      ),
    );
    const fresh = (await b("fnos/roots")).items[0].source;
    const many = await b("fnos/scans", { items: [{ ...fresh, path: "相册" }] });
    const local = await b("imports", {
      request: randomUUID(),
      processing: {},
      items: [{ name: "local.png", kind: "image", group: "" }],
    });
    const active = await b("fnos/imports", start(many));
    await until(tasks, (rows) =>
      rows.some((t) => t.id === active.id && t.copied > 0),
    );
    await b("vault/lock", {});
    await b("sessions", member);
    await until(tasks, (rows) =>
      rows.some((t) => t.id === active.id && t.state === "waiting"),
    );
    // Local upload APIs must reject even a known valid batch and asset ID.
    const snapshot = new DatabaseSync(join(s.data, "library.sqlite"), {
      readOnly: true,
    });
    const row = snapshot
      .prepare(
        "SELECT batch,id FROM assets WHERE batch IN (SELECT id FROM imports WHERE fnos_task=?) AND original_size IS NULL LIMIT 1",
      )
      .get(active.id);
    snapshot.close();
    const wrongApi = "imports/" + row.batch;
    await b(wrongApi + "/items/" + row.id, bytes, "PUT", 404);
    await b(wrongApi + "/commit", {}, "POST", 404);
    await b(wrongApi, undefined, "DELETE", 404);
    await b("fnos/imports/" + active.id + "/authorize", {});
    await set(false);
    const db = new DatabaseSync(join(s.data, "library.sqlite"), {
      readOnly: true,
    });
    try {
      assert.equal(
        db.prepare("SELECT state FROM fnos_tasks WHERE id=?").get(active.id)
          .state,
        "cancelled",
      );
      assert.equal(
        db
          .prepare(
            "SELECT count(*) n FROM imports WHERE fnos_task IS NOT NULL AND state='open'",
          )
          .get().n,
        0,
      );
      assert.equal(
        db.prepare("SELECT count(*) n FROM fnos_items WHERE submitted=0").get()
          .n,
        0,
      );
    } finally {
      db.close();
    }
    assert.equal((await b("imports")).total, 1);
    await b("imports/" + local.id, undefined, "DELETE");
    assert.equal((await b("gallery")).items[0].count, 3);
    await set(true);
    const comics = join(dir, "Books");
    await mkdir(comics);
    await writeFile(join(comics, "Set.pdf"), pdf(2));
    await writeFile(join(comics, "Notes.pdf"), pdf(1));
    const root = (await b("fnos/roots")).items[0].source;
    const docs = await b("fnos/scans", { items: [{ ...root, path: "Books" }] });
    assert.deepEqual(
      docs.items.map((item) => item.kind),
      ["pdf", "pdf"],
    );
    const docImport = start(docs);
    docImport.destinations = docs.items.map((item, index) => ({
      index,
      folder: item.folder,
      group: item.name === "Set.pdf" ? "new:Books" : "",
      catalog: { category: item.name === "Notes.pdf" ? "book" : undefined },
    }));
    await b("fnos/imports", docImport);
    await until(
      () => b("gallery?view=assets&format=pdf"),
      (page) => page.items.length === 2,
    );
    assert.equal(
      (await b("gallery?view=assets&category=book")).items[0].pdfPages,
      1,
    );
    assert.equal(
      (await b("collections")).items.find((c) => c.title === "Books").title,
      "Books",
    );
    console.log("fnOS import, encryption=" + encrypted + " OK");
  } finally {
    await s.close();
    await rm(dir, { recursive: true, force: true });
  }
}
await run(false);
await run(true);

// Force a failure after the first mixed segment committed and two more
// source copies were registered. The final state update can also fail.
async function cancelDuringProcessing() {
  const root = await mkdtemp(join(tmpdir(), "yo-fnos-cancel-"));
  Object.assign(process.env, {
    TRIM_DATA_ACCESSIBLE_PATHS: root,
    TRIM_APPDEST: root,
    TRIM_API_TOKEN: "",
    YOCHACHA_FPK: "1",
  });
  const s = await server(0);
  let db;
  try {
    const a = client(s.base),
      login = { username: "admin", password: password() };
    await a("setup", { ...login, locale: "zh-CN", encrypted: false });
    await a("sessions", login);
    const dir = join(root, "mixed");
    await mkdir(dir);
    const video = fixture(true);
    await writeFile(join(dir, "0.png"), fixture());
    for (let i = 1; i <= 34; i++) await writeFile(join(dir, i + ".mp4"), video);
    const source = (await a("fnos/roots")).items[0].source;
    const scan = await a("fnos/scans", {
      items: [{ ...source, path: "mixed" }],
    });
    db = new DatabaseSync(join(s.data, "library.sqlite"));
    db.exec(`PRAGMA busy_timeout=10000;
    CREATE TRIGGER stop_copy BEFORE UPDATE OF original_size ON assets
    WHEN (SELECT ordinal FROM fnos_items WHERE asset=NEW.id)=34
    BEGIN SELECT RAISE(ABORT,'interrupted'); END;
    CREATE TRIGGER stop_state BEFORE UPDATE OF state ON fnos_tasks
    WHEN NEW.state='blocked' BEGIN SELECT RAISE(ABORT,'cannot persist'); END;`);
    const request = {
      scan: scan.id,
      request: scan.id,
      order: scan.items
        .map((f, i) => i)
        .sort(
          (a, b) => parseInt(scan.items[a].name) - parseInt(scan.items[b].name),
        ),
      processing: {},
      destinations: [{ folder: "mixed", group: "new:mixed" }],
    };
    const { id } = await a("fnos/imports", request);
    const status = async () =>
      (await a("fnos/imports")).items.find((t) => t.id === id);
    const t = await until(status, (t) => t.state === "blocked");
    assert.equal(t.cause, "database");
    assert.equal(t.submitted, 32);
    assert.equal(t.copied, 2);
    const url = "fnos/imports/" + id;
    // An older service used waiting for every interruption. Its reusable
    // copies must not be offered for deletion as authorization failures.
    db.prepare(
      "UPDATE fnos_tasks SET state='waiting',error='数据库操作失败' WHERE id=?",
    ).run(id);
    assert.equal((await status()).state, "blocked");
    await a(
      "job-batches/fnos%3A" + id + "/discard?all=false",
      undefined,
      "GET",
      409,
    );
    for (let i = 0; i < 2; i++) await a(url, undefined, "DELETE");
    assert.equal((await a("fnos/imports", request)).id, id);
    await a(url + "/authorize", {}, "POST", 409);
    const stopped = await status();
    assert.equal(stopped.state, "cancelled");
    assert.equal(stopped.progress.unavailable, 3);
    assert.equal(stopped.copied, 0);
    assert.equal(stopped.submitted, 32);
    assert.equal(db.prepare("SELECT count(*) n FROM assets").get().n, 32);
    const finished = await until(status, (t) => t.progress.completed === 32);
    assert.equal(finished.progress.job_failed, 0);
    assert.equal(
      db.prepare("SELECT count(*) n FROM variants WHERE purpose='main'").get()
        .n,
      32,
    );
    assert.equal((await a("fnos/imports?history=true")).items[0].id, id);
    assert.deepEqual(await readFile(join(dir, "33.mp4")), video);
    console.log(
      "fnOS cancellation retained all 32 submitted files, including unfinished video jobs",
    );
  } finally {
    db?.close();
    await s.close();
    await rm(root, { recursive: true, force: true });
  }
}
await cancelDuringProcessing();
