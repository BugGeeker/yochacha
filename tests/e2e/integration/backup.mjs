import { readingFixture } from "../support/reading-fixture.mjs";
import {
  backupTask,
  server,
  client,
  password,
  fixture,
  importFile,
} from "../support/api.mjs";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import {
  mkdir,
  mkdtemp,
  rm,
  open,
  stat,
  readFile,
  rename,
  writeFile,
  symlink,
  unlink,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
const hash = (b) => createHash("sha256").update(b).digest("hex");
async function wait(a, id) {
  for (let n = 0; n < 300; n++) {
    const j = await backupTask(a, id);
    if (j.phase === "ready" || j.phase === "done") return j;
    if (j.phase === "failed") throw Error(j.error);
    await sleep(100);
  }
  throw Error("等待任务超时");
}
async function restored(a, token) {
  for (let n = 0; n < 400; n++) {
    await sleep(100);
    const s = await a("status");
    if (!s.maintenance) {
      if (!s.user && !s.setup) return;
      const tasks = await a(
        "admin/backups",
        undefined,
        "GET",
        200,
        token ? { "x-setup-token": token } : {},
      );
      throw Error(
        tasks.items.find((t) => t.kind === "restore")?.error ?? "切换失败",
      );
    }
  }
  throw Error("恢复超时");
}
const size = 4 << 20;
for (const encrypted of [false, true]) {
  const nas = await mkdtemp(join(tmpdir(), "yo-backup-fnos-"));
  Object.assign(process.env, {
    YOCHACHA_FPK: "1",
    TRIM_APPDEST: nas,
    TRIM_API_TOKEN: "",
    TRIM_DATA_ACCESSIBLE_PATHS: nas,
  });
  const s = await server(0),
    target = await server(0),
    a = client(s.base),
    b = client(target.base);
  const login = { username: "owner", password: password() },
    backupPassword = password(),
    proof = { password: login.password },
    unlock = {
      confirm: true,
      admin: login.username,
      adminPassword: login.password,
    };
  try {
    await a("setup", { locale: "en-US", ...login, encrypted });
    await a("sessions", login);
    if (encrypted)
      await a("vault/verify-recovery", await a("vault/setup", login));
    const directory = join(s.data, "backups");
    await rename(directory, directory + ".offline");
    await a("admin/backups", undefined, "GET", 503);
    await rename(directory + ".offline", directory);
    const src = fixture();
    const jpeg = readingFixture();
    const asset = await importFile(a, jpeg, "岸.jpg", "new:海岸");
    const main = await a("assets/" + asset + "/playback");
    const reading = "assets/" + asset + "/variants/" + main.id + "?reading=960";
    const webp = await a(reading);
    assert.equal(webp.toString("ascii", 8, 12), "WEBP");
    const album = (await a("collections")).items[0];
    const member = { username: "guest", password: password() },
      guest = client(s.base);
    await a("admin/users", member);
    await guest("sessions", member);
    member.password = password();
    await guest("me/password", member);
    await guest("sessions", member);
    if (encrypted)
      await guest("vault/verify-recovery", await guest("vault/setup", member));
    // A restore on a different NAS must not inherit grants or resume source reads.
    const guestId = (await a("admin/users")).items.find((u) => !u.admin).id;
    const permission = "admin/users/" + guestId + "/fnos-import";
    await a(permission, { enabled: true, username: member.username }, "PUT");
    await mkdir(join(nas, "family", "album"), { recursive: true });
    const sourcePath = "family/album/test.png";
    await writeFile(join(nas, sourcePath), src);
    await writeFile(join(nas, "moved.png"), src);
    const root = (await guest("fnos/roots")).items[0].source;
    const selectedFolder = await guest("fnos/scans", {
      items: [{ ...root, path: "family/album" }],
    });
    await guest("fnos/imports", {
      scan: selectedFolder.id,
      request: password(),
      order: [0],
      processing: {},
      destinations: [{ folder: "album", group: "" }],
    });
    const paths = async (api) =>
      (await api("jobs?history=true")).items.map((j) => j.path);
    for (let i = 0; i < 200 && !(await paths(guest)).includes(sourcePath); i++)
      await sleep(100);
    assert((await paths(guest)).includes(sourcePath));
    const previewNas = await guest("fnos/scans", {
      items: [{ ...root, path: "moved.png" }],
    });
    await unlink(join(nas, "moved.png"));
    const taskNas = await guest("fnos/imports", {
      scan: previewNas.id,
      request: password(),
      order: [0],
      processing: {},
      destinations: [{ folder: "", group: "" }],
    });
    assert.equal((await a("status")).skinTone, "off");
    assert.equal((await guest("status")).skinTone, "off");
    await guest("me/skin-tone", { skinTone: "natural" }, "PATCH");
    await a("me/skin-tone", { skinTone: "sakura" }, "PATCH");
    assert.equal((await guest("status")).skinTone, "natural");
    const grant = await a("collections/" + album.id + "/shares", {
      username: member.username,
    });
    const cpath = "collections/" + album.id;
    // Merge a duplicate, then verify that only the live library can replay its receipt.
    const duplicate = await a("collections", { title: "duplicate" });
    await a(
      "collections/" + duplicate.id + "/items",
      { items: [asset], revision: 0 },
      "PUT",
    );
    const merge = {
      kind: "merge",
      sourceIds: [duplicate.id],
      targetId: album.id,
    };
    const receipt = {
      request: merge,
      operationId: password(),
      previewToken: (await a("collections/organize/preview", merge))
        .previewToken,
    };
    const merged = await a("collections/organize/commit", receipt);
    const before = await a(cpath);
    await a(
      cpath + "/order",
      { mode: "manual", revision: before.revision, assetIds: [asset] },
      "PUT",
    );
    await guest(
      cpath + "/order",
      { mode: "global", revision: before.revision + 1 },
      "PUT",
      404,
    );
    const manual = {
      title: album.title,
      studio: "Studio A",
      creators: ["First", "Second", "Third"],
      cover: asset,
      revision: before.revision + 1,
    };
    await guest(cpath, manual, "PATCH", 404);
    const foreign = await guest("creators", { name: "Private" });
    await a(
      cpath,
      { ...manual, creators: ["Rollback", { id: foreign.id }] },
      "PATCH",
      404,
    );
    assert.equal((await a("creators")).items.length, 0);
    await a(cpath, manual, "PATCH");
    const label = (await a("studios")).items[0];
    await a(
      "studios/" + label.id,
      {
        name: label.name,
        revision: label.profile.revision,
        avatar: { data: src.toString("base64") },
        background: { data: jpeg.toString("base64"), x: 33, y: 67, zoom: 125 },
      },
      "PATCH",
    );
    const profile = (await a("studios")).items[0].profile;
    const photos = [
      profile.avatar.id,
      profile.background.id,
      profile.background.id + "?small=true",
    ].map((id) => "profile-images/" + id);
    const images = await Promise.all(photos.map((path) => a(path)));
    for (const [index, path] of photos.entries()) {
      assert.equal(images[index].toString("ascii", 8, 12), "WEBP");
      await guest(path, undefined, "GET", 404);
    }
    assert(images[2].length < images[1].length);
    const library = new DatabaseSync(join(s.data, "library.sqlite"), {
      readOnly: true,
    });
    let sessions;
    try {
      sessions = library
        .prepare("SELECT token,sealed_master FROM login_sessions")
        .all();
      assert(sessions.length > 0);
      const saved = library
        .prepare("SELECT image,preview FROM directory_images WHERE id=?")
        .get(profile.background.id);
      assert.equal(Buffer.from(saved.image).equals(images[1]), !encrypted);
      assert.equal(Buffer.from(saved.preview).equals(images[2]), !encrypted);
    } finally {
      library.close();
    }
    const pending = await a("imports", {
      processing: {},
      request: password(),
      items: [
        { name: "长卷.png", kind: "image", group: "" },
        {
          name: "待传.png",
          kind: "image",
          group: "new:续传",
          studioId: (await a(cpath)).studioId,
          issue: 19,
        },
      ],
    });
    await a(
      "imports/" + pending.id + "/items/" + pending.items[0],
      Buffer.concat([src, Buffer.alloc(size)]),
      "PUT",
    );
    for (let i = 0; i < 120 && !(await a(cpath)).coverFocus; i++)
      await sleep(100);
    const snapshot = await a(cpath);
    assert.equal(snapshot.cover, asset);
    assert.equal(snapshot.coverFocus.length, 2);
    const savedFolder = (await a("favorites", { name: "年度御姐" })).id;
    const likeFolder = (await a("favorites"))[0].id;
    await a("favorites/change", {
      id: asset,
      kind: "image",
      add: [savedFolder, likeFolder],
      remove: [],
    });
    const sharedFolder = (await guest("favorites", { name: "共享精选" })).id;
    await guest("favorites/change", {
      id: album.id,
      kind: "collection",
      grant: grant.id,
      add: [sharedFolder],
      remove: [],
    });
    const downloads = cpath + "/downloads";
    const selection = { all: true, items: [], grant: grant.id };
    const { token: previewToken, request } = await guest(
      downloads + "/preview",
      selection,
    );
    const ticket = await guest(downloads, {
      token: previewToken,
      request,
      selection,
    });
    await guest(downloads + "/" + ticket.id);
    // Leave a verified direct result awaiting an audience confirmation at
    // snapshot time. Restore must neither publish it nor retain NAS access.
    const ownerRoot = (await a("fnos/roots")).items[0].source;
    const scan = await a("fnos/scans", {
      items: [{ ...ownerRoot, path: sourcePath }],
    });
    const paused = await a("fnos/imports", {
      scan: scan.id,
      request: password(),
      order: [0],
      processing: { image: { format: "webp" } },
      destinations: [
        {
          folder: "",
          group: "existing:" + album.id,
          catalog: { audience: "" },
        },
      ],
    });
    const pausedTask = async (api) =>
      (await api("fnos/imports")).items.find((item) => item.id === paused.id);
    for (let i = 0; i < 200 && (await pausedTask(a)).state === "running"; i++)
      await sleep(100);
    const ready = await pausedTask(a);
    assert.equal(ready.state, "blocked");
    assert.equal(ready.cause, "other");
    assert.equal(ready.copied, 1);
    assert.equal(ready.submitted, 0);
    const path = "admin/backups";
    await a(
      path,
      { mode: "browser", password: password(), backupPassword },
      "POST",
      400,
    );
    const { taskId } = await a(path, {
      mode: "browser",
      ...proof,
      backupPassword,
    });
    await wait(a, taskId);
    const download = path + "/" + taskId + "/download",
      bytes = await a(download);
    assert(
      bytes.length > size && !bytes.includes(Buffer.from("SQLite format 3")),
    );
    assert(
      (
        await a(download, undefined, "GET", 206, { range: "bytes=19-123" })
      ).equals(bytes.subarray(19, 124)),
    );
    const blocks = [];
    for (let i = 0; i < bytes.length; i += size)
      blocks.push(bytes.subarray(i, i + size));
    const identity = hash(blocks.map(hash).join("")),
      token = { "x-setup-token": target.token };
    const upload = "admin/backup-uploads";
    const begin = () =>
      b(
        upload,
        { password: "", size: bytes.length, identity },
        "POST",
        200,
        token,
      );
    const t = await begin(),
      up = upload + "/" + t.id;
    const send = (i, code = 200) =>
      b(up + "/chunks/" + i, blocks[i], "PUT", code, {
        ...token,
        "x-chunk-sha256": hash(blocks[i]),
      });
    await send(1);
    await send(1);
    await b(
      upload,
      {
        password: "",
        size: bytes.length,
        identity: hash("mismatch"),
        resume: t.id,
      },
      "POST",
      409,
      token,
    );
    await target.restart();
    assert.equal((await begin()).id, t.id);
    assert.deepEqual((await b(up, undefined, "GET", 200, token)).accepted, [1]);
    const f = await open(join(target.data, "transfers", t.id + ".ycb"), "r+");
    await f.write(Buffer.from([blocks[1][0] ^ 1]), 0, 1, size);
    await f.close();
    assert.deepEqual((await b(up, undefined, "GET", 200, token)).accepted, []);
    await b(up + "/complete", {}, "POST", 400, token);
    for (const i of blocks.keys()) await send(i);
    await b(up + "/complete", {}, "POST", 200, token);
    const preview = "admin/restores/preview";
    const source = {
      source: t.id,
      server: false,
      password: "",
      backupPassword,
    };
    await b(
      preview,
      { ...source, backupPassword: "wrong" },
      "POST",
      400,
      token,
    );
    const plan = await b(preview, source, "POST", 200, token);
    assert.equal(plan.manifest.schema, 30);
    assert.equal(plan.manifest.assets, 4);
    await b(
      "admin/restores/" + plan.id + "/start",
      { ...unlock, password: "", backupPassword },
      "POST",
      200,
      token,
    );
    await restored(b, target.token);
    await target.restart();
    const receiver = client(target.base);
    await receiver("sessions", member);
    assert.equal((await receiver("status")).skinTone, "natural");
    await receiver(downloads + "/" + ticket.id, undefined, "GET", 404);
    await guest(downloads + "/" + ticket.id);
    const sharedPage = await receiver(cpath + "/items?grant=" + grant.id);
    const shared = sharedPage.album;
    assert.equal(shared.cover, asset);
    assert.deepEqual(shared.coverFocus, snapshot.coverFocus);
    const card = (await receiver("shared")).items[0];
    assert.equal(card.thumbnail, snapshot.items[0].thumbnail);
    assert.deepEqual(card.coverFocus, shared.coverFocus);
    assert(
      (
        await receiver(
          "assets/" +
            asset +
            "/variants/" +
            card.thumbnail +
            "?grant=" +
            grant.id,
        )
      ).length > 0,
    );
    assert.equal(sharedPage.items[0].id, asset);
    const sharedPath = "assets/" + asset;
    const available = await receiver(
      sharedPath + "/playback?grant=" + grant.id,
    );
    assert(
      (
        await receiver(
          sharedPath + "/variants/" + available.id + "?grant=" + grant.id,
        )
      ).length > 0,
    );
    assert.deepEqual(await receiver(reading + "&grant=" + grant.id), webp);
    await receiver("admin/backups", undefined, "GET", 403);
    await b("sessions", login);
    assert.deepEqual(await a("collections/organize/commit", receipt), merged);
    await b("collections/organize/commit", receipt, "POST", 404);
    assert.equal((await b("status")).skinTone, "sakura");
    const folders = await b("favorites");
    assert.deepEqual(
      folders.map((f) => [f.id, f.name, f.count, f.preview?.id]),
      [
        [likeFolder, null, 1, asset],
        [savedFolder, "年度御姐", 1, asset],
      ],
    );
    const received = (
      await receiver("favorites/search", { folder: sharedFolder })
    ).items;
    assert.equal(received[0].id, album.id);
    assert.equal(received[0].grant, grant.id);
    await receiver("favorites/search", { folder: savedFolder }, "POST", 404);
    assert.equal((await receiver("status")).fnosImport, false);
    await receiver("fnos/imports", undefined, "GET", 403);
    assert((await paths(receiver)).includes(sourcePath));
    assert(!(await paths(b)).includes(sourcePath));
    await receiver(
      "fnos/scans",
      { items: [{ ...root, path: sourcePath }] },
      "POST",
      403,
    );
    await b(permission, { enabled: true, username: member.username }, "PUT");
    const restoredNas = (await receiver("fnos/imports")).items.find(
      (t) => t.id === taskNas.id,
    );
    assert.equal(restoredNas.state, "cancelled");
    assert.equal(restoredNas.failed, 0);
    const cancelled = await pausedTask(b);
    assert.equal(cancelled.state, "cancelled");
    assert.equal(cancelled.copied, 0);
    assert.equal(cancelled.submitted, 0);
    assert.equal((await b(cpath)).items.length, 1);
    assert.deepEqual((await b("studios")).items[0].profile, profile);
    for (const [i, path] of photos.entries()) {
      assert.deepEqual(await b(path), images[i]);
      await receiver(path, undefined, "GET", 404);
    }
    const restoredAlbum = await b(cpath);
    assert.deepEqual(restoredAlbum.creators, snapshot.creators);
    assert.deepEqual(
      restoredAlbum.creators.map((c) => c.name),
      manual.creators,
    );
    for (const k of ["creators", "creatorId", "creatorCount"]) {
      assert(!(k in shared));
      assert(!(k in card));
    }
    assert.equal(restoredAlbum.orderMode, "manual");
    assert.equal(restoredAlbum.studioId, snapshot.studioId);
    assert.equal(restoredAlbum.studio, "Studio A");
    assert(!("studioId" in shared));
    assert.equal(restoredAlbum.cover, asset);
    assert.equal(restoredAlbum.items[0].id, asset);
    assert.equal((await b("imports")).items[0].id, pending.id);
    const openBatch = (await b("imports")).items[0];
    assert.deepEqual(
      openBatch.missing.map((i) => i.id),
      [pending.items[1]],
    );
    await b("imports/" + pending.id + "/items/" + pending.items[1], src, "PUT");
    await b("imports/" + pending.id + "/commit", {});
    assert.equal((await b("imports")).items.length, 0);
    assert.equal(
      (await b("gallery?studioId=" + snapshot.studioId + "&issue=19")).items[0]
        .title,
      "续传",
    );
    const version = await b("assets/" + asset + "/playback");
    assert.deepEqual(
      await b("assets/" + asset + "/variants/" + version.id),
      jpeg,
    );
    // 同一浏览器归档再走一次已有库替换，确认恢复后新增的批次提交留在旧库。
    if (!encrypted) {
      const retained = (await b(path)).libraries.map((lib) => lib.id);
      const again = await b(upload, { ...proof, size: bytes.length, identity });
      const key = upload + "/" + again.id;
      for (const i of blocks.keys()) {
        await b(key + "/chunks/" + i, blocks[i], "PUT", 200, {
          "x-chunk-sha256": hash(blocks[i]),
        });
      }
      await b(key + "/complete", {});
      const swap = await b(preview, { ...source, ...proof, source: again.id });
      await b("admin/restores/" + swap.id + "/start", {
        ...proof,
        ...unlock,
        backupPassword,
      });
      await restored(b);
      await b("sessions", login);
      assert.equal((await b("imports")).items[0].id, pending.id);
      const after = (await b(path)).libraries.map((lib) => lib.id);
      assert.equal(after.length, retained.length + 1);
      assert(retained.every((id) => after.includes(id)));
    }
    const stream = await a(path, { ...proof, mode: "stream", plain: true });
    const raw = await a(path + "/" + stream.taskId + "/download");
    assert(raw.includes(Buffer.from("SQLite format 3")));
    for (const session of sessions) {
      assert(!raw.includes(session.token));
      if (session.sealed_master) assert(!raw.includes(session.sealed_master));
    }
    assert.equal(raw.includes(src), !encrypted);
    assert.equal(raw.includes(webp), !encrypted);
    const formal = await a(path, { ...proof, mode: "server", plain: true });
    await wait(a, formal.taskId);
    const filename = join(s.data, "backups", formal.taskId + ".ycb");
    const original = await readFile(filename);
    const directoryId = join(s.data, "backups", ".yochacha-directory");
    await rename(filename, filename + ".moved");
    const missing = await backupTask(a, formal.taskId);
    assert(missing.error);
    await rename(directoryId, directoryId + ".offline");
    const offline = await backupTask(a, formal.taskId);
    assert(offline.error && offline.error !== missing.error);
    await rename(directoryId + ".offline", directoryId);
    await rename(filename + ".moved", filename);
    assert.equal((await backupTask(a, formal.taskId)).error, null);

    const check = { ...proof, source: formal.taskId, server: true };
    await a(preview, { ...check, source: "../" + formal.taskId }, "POST", 400);
    const linkId = password();
    const link = join(s.data, "backups", linkId + ".ycb");
    await symlink(filename, link);
    await a(preview, { ...check, source: linkId }, "POST", 400);
    await unlink(link);
    // 重启后目录中的正式包仍可供新会话核验。
    await s.restart();
    await a("sessions", login);
    const modified = Buffer.from(original);
    modified[Math.floor(modified.length / 2)] ^= 1;
    for (const damaged of [
      original.subarray(0, -3),
      modified,
      Buffer.concat([original, Buffer.from([0])]),
    ]) {
      await writeFile(filename, damaged);
      const failed = await a(preview, check);
      await a("admin/restores/" + failed.id + "/start", {
        ...proof,
        ...unlock,
      });
      await assert.rejects(
        () => restored(a),
        /backup|verification|disk|archive|validation|integrity|check/i,
      );
      assert((await a("status")).user);
      assert.equal((await a(cpath)).items[0].id, asset);
    }
    await writeFile(filename, original);
    const replacement = await a(preview, check);
    await a("admin/restores/" + replacement.id + "/start", {
      ...proof,
      ...unlock,
    });
    await restored(a);
    await a("sessions", login);
    assert.equal((await a(path)).libraries[0].id, "base");
    await a(
      "admin/libraries/base/remove",
      { ...proof, confirm: "wrong" },
      "POST",
      403,
    );
    await a("admin/libraries/base/remove", { ...proof, confirm: "base" });
    assert.equal((await a(path)).libraries.length, 0);
    assert((await stat(filename)).size > 0);
    console.log(
      "PASS backup restore",
      encrypted ? "encrypted" : "plain",
      bytes.length,
    );
  } finally {
    await s.close();
    await target.close();
    await rm(nas, { recursive: true, force: true });
  }
}
