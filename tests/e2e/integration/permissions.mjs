import assert from "node:assert/strict";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { objectPath } from "../support/objects.mjs";
import schema from "../../../packages/api-client/openapi.json" with { type: "json" };
import {
  client,
  fixture,
  importFile,
  password,
  publishedBatch,
  server,
} from "../support/api.mjs";

// Keep the deny checks in sync with the admin API. Supply parseable bodies so
// validation failures cannot pass for authorization decisions.
async function adminOnly(member, admin, target, encrypted) {
  assert.equal((await admin("status")).fnosImport, undefined);
  await admin("fnos/roots", undefined, "GET", 404);
  await member("fnos/roots", undefined, "GET", 404);
  const { config, revision } = await admin("admin/cdn");
  const pass = password();
  const id = target.id;
  const auth = { username: target.username, currentPassword: pass };
  const bodies = {
    startUpload: { size: 64, identity: "a".repeat(64), password: pass },
    uploadStatus: undefined,
    uploadChunk: Buffer.alloc(64),
    finishUpload: {},
    listBackups: undefined,
    exportBackup: { mode: "browser", password: pass, plain: true },
    confirmReset: { id, confirm: true },
    prepareReset: { password: pass, phrase: "永久清空全部数据" },
    clearBackup: undefined,
    stopBackup: undefined,
    downloadBackup: undefined,
    cdnSettings: undefined,
    saveCdn: {
      config,
      revision,
      password: pass,
      rotate_origin: false,
      rotate_signing: false,
    },
    probeCdn: {},
    removeLibrary: { password: pass, confirm: id },
    previewRestore: { password: pass, server: true, source: id },
    restoreStatus: undefined,
    startRestore: {
      password: pass,
      admin: "admin",
      adminPassword: pass,
      confirm: true,
    },
    updateSettings: { hours: 12, encrypted, autoHideGallery: false },
    getLibraryUsage: undefined,
    getTranscodeResources: undefined,
    listUsers: undefined,
    createUser: { username: "extra", password: pass },
    setFnosPermission: { enabled: true, username: target.username },
    deleteMember: auth,
    renameMember: { ...auth, newUsername: "renamed" },
  };
  const covered = new Set();
  for (const [path, methods] of Object.entries(schema.paths)) {
    if (!path.startsWith("/api/admin/")) continue;
    const url = path
      .slice("/api/".length)
      .replace("{id}", id)
      .replace("{idx}", "0");
    for (const [method, { operationId }] of Object.entries(methods)) {
      assert(Object.hasOwn(bodies, operationId), operationId);
      await member(url, bodies[operationId], method.toUpperCase(), 403);
      covered.add(operationId);
    }
  }
  assert.deepEqual(covered, new Set(Object.keys(bodies)));
}

function checkStatus(status, ready, admin) {
  for (const field of [
    "performance",
    "workers",
    "parallelism",
    "backupRetentionDays",
    "fixed",
  ])
    assert.equal(Object.hasOwn(status, field), admin, field);
  for (const field of [
    "videoPosition",
    "hours",
    "cleanImportTitles",
    "autoHideGallery",
  ])
    assert.equal(Object.hasOwn(status, field), ready, field);
  if (!ready) {
    assert.equal(status.processing, null);
    assert.equal(status.cdnRevision, undefined);
    assert.equal(status.cdn, undefined);
  }
}

async function run(encrypted) {
  const s = await server(4557);
  const anonymous = client(s.base),
    admin = client(s.base);
  const a = client(s.base),
    b = client(s.base);
  async function activate(req, username, isAdmin = false) {
    const login = { username, password: password() };
    if (isAdmin) await req("setup", { locale: "en-US", ...login, encrypted });
    else {
      await admin("admin/users", login);
      await req("sessions", login);
      checkStatus(await req("status"), false, false);
      await req("gallery", undefined, "GET", 403);
      login.password = password();
      await req("me/password", { password: login.password });
    }
    await req("sessions", login);
    if (encrypted) {
      const recovery = await req("vault/setup", login);
      checkStatus(await req("status"), false, false);
      await req("admin/backups", undefined, "GET", 403);
      await req("vault/verify-recovery", recovery);
    }
    const status = await req("status");
    checkStatus(status, true, isAdmin);
    assert.equal(status.user.admin, isAdmin);
    return { ...login, id: status.user.id };
  }
  try {
    await activate(admin, "admin", true);
    await anonymous("admin/storage", undefined, "GET", 401);
    const empty = await admin("admin/storage");
    assert(empty.database > 0);
    assert.equal(empty.images + empty.videos + empty.pdf, 0);
    checkStatus(await anonymous("status"), false, false);
    await anonymous("admin/backups", undefined, "GET", 403, {
      "x-setup-token": s.token,
    });
    if (process.platform !== "win32") {
      for (const suffix of ["", "-wal", "-shm"]) {
        const { mode } = await stat(join(s.data, "library.sqlite" + suffix));
        assert.equal(mode & 0o077, 0, "SQLite permissions " + suffix);
      }
    }
    const alice = await activate(a, "alice");
    const bob = await activate(b, "bob");
    await adminOnly(a, admin, bob, encrypted);
    assert.equal((await a("status")).autoHideGallery, true);
    const settings = { hours: 24, encrypted };
    await admin(
      "admin/settings",
      { ...settings, autoHideGallery: false },
      "PATCH",
    );
    assert.equal((await b("status")).autoHideGallery, false);
    await admin(
      "admin/settings",
      { ...settings, privacyAction: "blur" },
      "PATCH",
    );
    await s.restart();
    const saved = await a("status");
    assert.equal(saved.autoHideGallery, false);
    assert.equal(saved.privacyAction, "blur");
    await admin(
      "admin/settings",
      { ...settings, autoHideGallery: true },
      "PATCH",
    );
    assert.equal((await b("status")).privacyAction, "blur");

    const image = fixture();
    const input = {
      processing: {},
      request: password(),
      items: [
        {
          kind: "image",
          name: "private.png",
          group: "new:album",
          creator: "author",
          studio: "private studio",
        },
      ],
    };
    const batch = await b("imports", input);
    const [asset] = batch.items;
    const batchPath = "imports/" + batch.id;
    const upload = batchPath + "/items/" + asset;
    assert.equal((await a("imports")).total, 0);
    const own = await a("imports", input);
    assert.notEqual(own.id, batch.id);
    await a(upload, image, "PUT", 404);
    await a("imports/" + own.id + "/items/" + asset, image, "PUT", 404);
    await a(batchPath, undefined, "DELETE", 404);
    await a("imports/" + own.id, undefined, "DELETE");
    await b(upload, image, "PUT");
    await a(batchPath + "/commit", {}, "POST", 404);
    await b(batchPath + "/commit", {});
    await publishedBatch(b, batch);
    const cid = (await b("collections")).items[0].id;
    const cp = "collections/" + cid,
      ap = "assets/" + asset;
    await b(ap, { title: "public", author: "private author" }, "PATCH");
    await b(ap + "/tags", { tags: ["private"] }, "PUT");
    await b(cp + "/tags", { tags: ["private"] }, "PUT");
    const detail = await b(cp);
    const main = (await b(ap + "/playback")).id;
    const media = await Promise.all(
      [main, detail.items[0].thumbnail].map((id) =>
        stat(objectPath(s.data, id)),
      ),
    );
    const usage = await admin("admin/storage");
    assert.equal(usage.images, media[0].size + media[1].size);
    assert.equal(usage.videos + usage.pdf, 0);
    const { revision, creatorId, studioId } = detail;
    assert(studioId);
    assert.deepEqual((await a("studios")).items, []);
    await a("studios/" + studioId, { name: "renamed" }, "PATCH", 404);
    await a("studios/" + studioId, undefined, "DELETE", 409);
    await a("collections", { title: "wrong owner", studioId }, "POST", 404);
    await a(
      "imports",
      {
        ...input,
        request: password(),
        items: [{ name: "a", kind: "image", group: "new:a", studioId }],
      },
      "POST",
      404,
    );
    await a(
      "imports",
      {
        ...input,
        request: password(),
        items: [
          {
            name: "a",
            kind: "image",
            group: "new:a",
            creators: ["New", { id: creatorId }],
          },
        ],
      },
      "POST",
      404,
    );
    assert.deepEqual((await a("creators")).items, []);
    assert.deepEqual((await a("gallery?studioId=" + studioId)).items, []);
    assert.deepEqual((await a("creators?studioId=" + studioId)).items, []);
    const file = ap + "/variants/" + main;
    const thumb = ap + "/variants/" + detail.items[0].thumbnail;
    assert(creatorId && detail.items[0].thumbnail);
    assert.deepEqual(await b(file), image);
    assert((await b(thumb)).length > 0);
    const filter = { query: "private", selected: ["private"], include: true };
    const key = (await b("filters", filter)).id;
    assert.deepEqual(await b("filters/" + key), filter);
    assert.equal(await a("filters/" + key), null);
    await anonymous(file, undefined, "GET", 401);
    for (const req of [a, admin]) {
      for (const url of [
        "collections",
        "creators",
        "gallery",
        "gallery?view=assets",
        "gallery?creatorId=" + creatorId,
        "jobs?history=true",
        "jobs?batch=" + batch.id,
        "shared",
      ])
        assert.deepEqual((await req(url)).items, [], url);
      assert.deepEqual((await req("gallery")).tags, []);
      for (const url of [cp, cp + "/items", ap + "/playback", file, thumb])
        await req(url, undefined, "GET", 404);
      await req(file, undefined, "HEAD", 404);
      await req(file, undefined, "GET", 404, { range: "bytes=0-8" });
      await req(thumb, undefined, "GET", 404, { "if-none-match": "*" });
    }
    const grant = (await b(cp + "/shares", { username: alice.username })).id;
    const query = "?grant=" + grant;
    const outside = await importFile(b, image, "unshared.png", "");
    const outsidePath = "assets/" + outside;
    const outsideVersion = (await b(outsidePath + "/playback")).id;
    await a(outsidePath + "/playback" + query, undefined, "GET", 404);
    await a(
      outsidePath + "/variants/" + outsideVersion + query,
      undefined,
      "GET",
      404,
    );
    await a(ap + "/variants/" + outsideVersion + query, undefined, "GET", 404);
    if (encrypted) {
      const items = [{ asset, version: main, grant, start: 0 }];
      await a("media/tickets", { account: bob.id, items }, "POST", 403);
    }
    await a(cp + query, undefined, "GET", 404);
    const page = await a(cp + "/items" + query);
    assert(!JSON.stringify(page).includes("private"));
    await admin(cp + "/items" + query, undefined, "GET", 404);
    assert.equal(page.items[0].title, "public");
    assert(!("creatorId" in page.album));
    for (const visible of [page.album, (await a("shared")).items[0]]) {
      assert(!("studioId" in visible));
      assert(!("studio" in visible));
    }
    assert.equal(page.album.author, null);
    assert.deepEqual(await a(file + query), image);
    await a(file, undefined, "GET", 404);
    await admin(file + query, undefined, "GET", 404);
    await admin(cp + query, undefined, "GET", 404);
    assert.deepEqual((await a(cp + "/shares")).items, []);
    await a(cp + "/shares", { username: "admin" }, "POST", 404);
    await a(cp + "/shares/" + grant, undefined, "DELETE", 404);
    await a(cp, { title: "changed", revision }, "PATCH", 404);
    await a(
      cp + "?deleteExclusiveAtRevision=" + revision,
      undefined,
      "DELETE",
      404,
    );
    await a(cp + "/order", { revision, mode: "original" }, "PUT", 404);
    await a(cp + "/items", { revision, items: [] }, "PUT", 409);
    await a(ap, { title: "changed" }, "PATCH", 404);
    for (const path of [ap, cp])
      await a(path + "/tags", { tags: [] }, "PUT", 404);
    await a("creators/" + creatorId, { name: "changed" }, "PATCH", 404);
    await a("creators/" + creatorId, undefined, "DELETE", 409);
    await a(
      "imports",
      {
        processing: {},
        request: password(),
        items: [{ ...input.items[0], creator: "", group: "existing:" + cid }],
      },
      "POST",
      404,
    );
    const mine =
      "collections/" + (await a("collections", { title: "mine" })).id;
    await a(mine + "/items", { revision: 0, items: [asset] }, "PUT", 404);
    assert.deepEqual((await a(mine)).items, []);
    const unchanged = await b(cp);
    assert.equal(unchanged.revision, revision);
    assert.equal(unchanged.title, detail.title);
    assert.deepEqual(unchanged.tags, detail.tags);
    assert.deepEqual(
      unchanged.items.map((i) => [i.id, i.title, i.tags]),
      [[asset, "public", ["private"]]],
    );
    assert.equal((await b(cp + "/shares")).items[0].id, grant);
    await b(cp + "/shares/" + grant, undefined, "DELETE");
    for (const path of [cp, cp + "/items", ap + "/playback", file, thumb])
      await a(path + query, undefined, "GET", 404);
    assert.deepEqual((await a("shared")).items, []);
    const second = client(s.base);
    await second("sessions", alice);
    await a("vault/lock", {});
    await second(mine, undefined, "GET", 401);
    assert.deepEqual(await b(file), image);
    console.log(
      "PASS member isolation, read-only sharing, admin routes and revocation",
      { encrypted },
    );
  } finally {
    await s.close();
  }
}
await run(false);
await run(true);
