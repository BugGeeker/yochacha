import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import {
  client,
  server,
  password,
  fixture,
  importFile,
} from "../support/api.mjs";

for (const encrypted of [false, true]) {
  const service = await server(0);
  const api = client(service.base),
    reader = client(service.base);
  const owner = { username: "owner", password: password() };
  const guest = { username: "reader", password: password() };
  async function setup(req, account) {
    if (!encrypted) return;
    const { recovery } = await req("vault/setup", account);
    await req("vault/verify-recovery", { recovery });
  }
  const path = "collections/organize/";
  const preview = (req, status = 200) =>
    api(path + "preview", req, "POST", status);
  const payload = async (request) => ({
    request,
    operationId: randomUUID(),
    previewToken: (await preview(request)).previewToken,
  });
  const commit = (body, status = 200) =>
    api(path + "commit", body, "POST", status);
  const get = (id) => api("collections/" + id);
  const ids = async (id) => (await get(id)).items.map((x) => x.id);
  async function create(title, items) {
    const { id } = await api("collections", {
      title,
      tags: [title, "Art"],
      creator: title,
    });
    await api("collections/" + id + "/items", { items, revision: 0 }, "PUT");
    return id;
  }
  let db;
  try {
    await api("setup", { locale: "zh-CN", ...owner, encrypted });
    await api("sessions", owner);
    await setup(api, owner);
    await api("admin/users", guest);
    await reader("sessions", guest);
    guest.password = password();
    await reader("me/password", { password: guest.password });
    await reader("sessions", guest);
    await setup(reader, guest);
    const file = fixture(),
      files = [];
    for (let i = 0; i < 4; i++)
      files.push(await importFile(api, file, "same.png", ""));
    const [a, b, c, d] = files;
    const A = await create("A", [a, b]),
      B = await create("B", [b, c]),
      C = await create("C", [c, d]),
      D = await create("D", [c]);
    const share = (id) =>
      api("collections/" + id + "/shares", { username: guest.username });
    const old = await share(B);
    const other = { username: "second", password: password() };
    const secondReader = client(service.base);
    await api("admin/users", other);
    await secondReader("sessions", other);
    other.password = password();
    await secondReader("me/password", { password: other.password });
    await secondReader("sessions", other);
    await setup(secondReader, other);
    const sourceOnly = await api("collections/" + B + "/shares", {
      username: other.username,
    });
    const untouched = await api("collections/" + D + "/shares", {
      username: other.username,
    });
    const download = async (req, id, grant) => {
      const route = "collections/" + id + "/downloads";
      const selection = { all: true, items: [], grant };
      const { request, token } = await req(route + "/preview", selection);
      return route + "/" + (await req(route, { selection, request, token })).id;
    };
    const oldZip = await download(secondReader, B, sourceOnly.id);
    await secondReader(oldZip);
    const merge = {
      kind: "merge",
      sourceIds: [B, C],
      targetId: A,
      metadata: {
        title: "Selected",
        creators: ["Other"],
        issue: 2,
        cover: d,
        studio: "Gallery",
      },
    };
    await preview({ ...merge, sourceIds: [A] }, 400);
    await preview({ ...merge, sourceIds: [B, B] }, 400);
    await reader(path + "preview", merge, "POST", 404);
    const stale = await payload(merge);
    const initial = await share(A);
    await commit(stale, 409);
    const oldAudience = await payload(merge);
    await api(
      "collections/" + A + "/shares/" + initial.id,
      undefined,
      "DELETE",
    );
    const changed = await api("collections/" + A + "/shares", {
      username: other.username,
    });
    await commit(oldAudience, 409);
    const replaced = await payload(merge);
    await api(
      "collections/" + A + "/shares/" + changed.id,
      undefined,
      "DELETE",
    );
    const active = await share(A);
    await commit(replaced, 409);
    // Even the same username now has a different grant.
    await commit(oldAudience, 409);
    const staleTags = await payload(merge);
    await api(
      "collections/" + C + "/tags",
      { tags: ["C", "art", "new"] },
      "PUT",
    );
    await commit(staleTags, 409);
    const p = await preview(merge);
    assert.deepEqual(p.targetRecipients, [guest.username]);
    const samePreview = await preview({ ...merge, metadata: undefined });
    assert.deepEqual(samePreview.counts, p.counts);
    assert.deepEqual(samePreview.target.creators, ["A"]);
    await reader(path + "commit", await payload(merge), "POST", 404);
    assert.deepEqual(
      [p.addedCount, p.overlapCount, p.targetRecipientCount],
      [2, 2, 1],
    );
    assert.deepEqual(
      p.counts.map((x) => x.after),
      [0, 0, 4],
    );
    assert.equal((await api("creators")).items.length, 4);
    const job = await payload(merge);
    await commit({ ...job, request: { ...merge, targetId: D } }, 409);
    const first = await api("collections/" + A + "/items?limit=1");
    db = new DatabaseSync(join(service.data, "library.sqlite"));
    db.exec("PRAGMA busy_timeout=5000");
    const pending = await api("imports", {
      request: randomUUID(),
      processing: {},
      items: [{ kind: "image", name: "extra.png", group: "existing:" + C }],
    });
    await preview(merge, 409);
    await commit(job, 409);
    await api("imports/" + pending.id, undefined, "DELETE");
    db.exec(`PRAGMA foreign_keys=ON;
      INSERT INTO fnos_tasks(id,owner,request,created,expires,state,total)
        SELECT 'pending',owner,'pending',0,0,'partial',1 FROM collections WHERE id='${C}';
      INSERT INTO fnos_groups VALUES('pending','new:C','${C}');
      INSERT INTO fnos_items(asset,task,ordinal,root,path,stamp) VALUES('missing','pending',0,'','','');`);
    await preview(merge, 409);
    db.exec("DELETE FROM fnos_tasks WHERE id='pending'");
    await commit({ ...job, previewToken: "0.invalid" }, 409);
    // Fail at each destructive boundary, then retry the original preview.
    const failures = [
      "DELETE ON collections WHEN OLD.id='" + C + "'",
      ...(encrypted ? ["INSERT ON share_keys"] : []),
      "INSERT ON organize_receipts",
    ];
    for (const statement of failures) {
      db.exec(
        `CREATE TRIGGER fail_organize BEFORE ${statement} BEGIN SELECT RAISE(ABORT,'test rollback'); END`,
      );
      await commit(job, 500);
      db.exec("DROP TRIGGER fail_organize");
      assert.deepEqual(await ids(A), [a, b]);
      assert.deepEqual(await ids(B), [b, c]);
      assert.deepEqual(await ids(C), [c, d]);
      await reader(
        "assets/" + c + "/playback?grant=" + active.id,
        undefined,
        "GET",
        404,
      );
      assert.equal((await get(A)).title, "A");
      assert.equal((await api("creators")).items.length, 4);
      assert.equal(
        db.prepare("SELECT count(*) AS n FROM organize_receipts").get().n,
        0,
      );
    }
    const result = await commit(job);
    assert.deepEqual(await commit(job), result);
    await commit({ ...job, request: { ...merge, targetId: D } }, 409);
    assert.equal(result.targetId, A);
    assert.deepEqual(await ids(A), files);
    assert.deepEqual(await ids(D), [c]);
    const info = await get(A);
    assert.equal(info.cover, d);
    assert.equal(info.author, "Other");
    assert.equal(info.title, "Selected");
    assert.equal(info.studio, "Gallery");
    assert.deepEqual(info.tags.sort(), ["A", "Art", "B", "C", "new"]);
    assert.equal((await api("gallery?view=assets")).items.length, 4);
    await api("collections/" + B, undefined, "GET", 404);
    await api(
      "collections/" + A + "/items?after=" + first.nextCursor,
      undefined,
      "GET",
      409,
    );
    await reader(
      "assets/" + c + "/playback?grant=" + old.id,
      undefined,
      "GET",
      404,
    );
    const playback = await reader(
      "assets/" + d + "/playback?grant=" + active.id,
    );
    assert.deepEqual(
      await reader(
        "assets/" + d + "/variants/" + playback.id + "?grant=" + active.id,
      ),
      file,
    );
    await secondReader(oldZip, undefined, "GET", 404);
    await secondReader(
      "assets/" + b + "/playback?grant=" + sourceOnly.id,
      undefined,
      "GET",
      404,
    );
    await secondReader(
      "assets/" + b + "/playback?grant=" + active.id,
      undefined,
      "GET",
      404,
    );
    assert.equal((await secondReader("shared")).items.length, 1);
    await secondReader("assets/" + c + "/playback?grant=" + untouched.id);
    const oldTargetZip = await download(reader, A, active.id);
    const move = {
      kind: "move",
      sourceId: A,
      targetId: D,
      assetIds: [d, c],
      keepSource: false,
    };
    await preview({ ...move, assetIds: [a, a] }, 400);
    await preview({ ...move, assetIds: [] }, 400);
    assert.equal((await preview(move)).addedCount, 1);
    await commit(await payload(move));
    assert.deepEqual(await ids(A), [a, b]);
    assert.equal((await get(A)).cover, null);
    assert.deepEqual(await ids(D), [c, d]);
    await reader(
      "assets/" + d + "/playback?grant=" + active.id,
      undefined,
      "GET",
      404,
    );
    await reader(oldTargetZip, undefined, "GET", 404);
    await reader("assets/" + b + "/playback?grant=" + active.id);
    await secondReader("assets/" + d + "/playback?grant=" + untouched.id);
    if (encrypted) {
      const keys = (grant) =>
        db
          .prepare(
            "SELECT asset FROM share_keys WHERE grant_id=? ORDER BY asset",
          )
          .all(grant)
          .map((row) => row.asset);
      assert.deepEqual(keys(active.id), [a, b].sort());
      assert.deepEqual(keys(untouched.id), [c, d].sort());
      assert.deepEqual(keys(old.id), []);
      assert.deepEqual(keys(sourceOnly.id), []);
    }
    await preview({ ...move, assetIds: [c] }, 409);
    const noChange = {
      ...move,
      sourceId: D,
      targetId: await create("E", [c, d]),
      keepSource: true,
    };
    assert.equal((await preview(noChange)).addedCount, 0);
    await commit(await payload(noChange), 409);
    assert.deepEqual(await ids(D), [c, d]);
    // The target gains exclusive items even if no rows need inserting.
    // A stale dissolve must not delete media covered by another album at preview time.
    const previous = (await get(noChange.targetId)).revision;
    const moved = await commit(
      await payload({ ...noChange, keepSource: false }),
    );
    await api(
      "collections/" +
        noChange.targetId +
        "?deleteExclusiveAtRevision=" +
        previous,
      undefined,
      "DELETE",
      409,
    );
    assert.equal(moved.revisions[noChange.targetId], previous + 1);
    assert.deepEqual(await ids(noChange.targetId), [c, d]);
    assert.deepEqual(await ids(D), []);
    const duplicate = await create("Copy", [a]);
    const patch = {
      kind: "merge",
      sourceIds: [duplicate],
      targetId: A,
      metadata: { title: "With studio", creators: ["Other"], issue: 2 },
    };
    const current = await get(A);
    await api(
      "collections/" + A,
      { title: current.title, cover: a, revision: current.revision },
      "PATCH",
    );
    const inherited = await preview(patch);
    assert.equal(inherited.target.cover, a);
    assert.equal(inherited.target.studio, "Gallery");
    assert.equal(inherited.addedCount, 0);
    assert.deepEqual(inherited.targetRecipients, [guest.username]);
    const cleared = await preview({
      ...patch,
      metadata: { ...patch.metadata, cover: null, studioId: null },
    });
    assert.equal(cleared.target.cover, null);
    assert.equal(cleared.target.studio, null);
    await commit(await payload(patch));
    assert.equal((await get(A)).cover, a);
    assert.equal((await get(A)).studio, "Gallery");
    const split = {
      kind: "split",
      sourceId: A,
      assetIds: [b, a],
      newCollection: { title: "New" },
      keepSource: true,
    };
    const splitJob = await payload(split);
    db.exec(
      "CREATE TRIGGER fail_split BEFORE INSERT ON collection_items BEGIN SELECT RAISE(ABORT,'split rollback'); END",
    );
    await commit(splitJob, 500);
    db.exec("DROP TRIGGER fail_split");
    assert.ok(!(await api("collections")).items.some((x) => x.title === "New"));
    const [one, two] = await Promise.all([commit(splitJob), commit(splitJob)]);
    assert.deepEqual(one, two);
    assert.deepEqual(
      await commit({
        ...splitJob,
        operationId: splitJob.operationId.toUpperCase().replaceAll("-", ""),
      }),
      one,
    );
    assert.equal(
      (await api("collections")).items.filter((x) => x.title === "New").length,
      1,
    );
    assert.deepEqual(await ids(one.targetId), [a, b]);
    assert.deepEqual(await ids(A), [a, b]);
    assert.deepEqual(
      (await api("collections/" + one.targetId + "/shares")).items,
      [],
    );
    const second = await commit(await payload({ ...split, keepSource: false }));
    assert.deepEqual(await ids(A), []);
    assert.deepEqual(await ids(second.targetId), [a, b]);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    db.close();
    db = undefined;
    await service.restart();
    await api("sessions", owner);
    assert.deepEqual(await commit(splitJob), one);
    console.log("collection organize passed", { encrypted });
  } finally {
    db?.close();
    await service.close();
  }
}
