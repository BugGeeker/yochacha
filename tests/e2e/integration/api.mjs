import assert from "node:assert/strict";
import { objectFiles } from "../support/objects.mjs";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import {
  client,
  loginBody,
  server,
  password,
  fixture,
  importFile,
} from "../support/api.mjs";
async function run(encrypted) {
  const service = await server();
  const { base } = service;
  const a = client(base),
    b = client(base),
    c = client(base),
    other = client(base);
  const admin = { username: "owner", password: password() };
  const user = { username: "viewer", password: password() };
  async function init(req, login) {
    const { recovery } = await req("vault/setup", login);
    await req("gallery", undefined, "GET", 403);
    await req("vault/verify-recovery", { recovery: "invalid" }, "POST", 400);
    const batch = {
      processing: {},
      request: randomUUID(),
      items: [{ kind: "image", group: "", name: "未验证.png" }],
    };
    await req("imports", batch, "POST", 403);
    if (login.username === "owner") {
      await service.restart();
      await req("sessions", login);
      await req("imports", batch, "POST", 403);
    }
    await req("vault/verify-recovery", { recovery });
    return recovery;
  }
  try {
    await a("setup", { locale: "en-US", ...admin, encrypted });
    if (!encrypted) {
      const submit = async (body) => {
        const response = await fetch(base + "/api/sessions", {
          method: "POST",
          headers: {
            "x-yochacha": "1",
            "content-type": "application/json",
            "accept-language": "zh-CN",
          },
          body: JSON.stringify(body),
        });
        return [response.status, (await response.json()).message];
      };
      assert.deepEqual(await submit(admin), [400, "请刷新页面后再登录"]);
      assert.deepEqual(await submit({ ...admin, extra: "x".repeat(8192) }), [
        413,
        "请求内容过大",
      ]);
      const valid = await loginBody(base, admin);
      const changed = structuredClone(valid);
      changed.proof.challenge.expires++;
      assert.deepEqual(await submit(changed), [400, "登录验证失败，请重试"]);
      assert.deepEqual(await submit({ ...valid, password: "wrong" }), [
        400,
        "用户名或密码不正确",
      ]);
      assert.deepEqual(await submit(valid), [400, "登录验证失败，请重试"]);
      const once = await loginBody(base, admin);
      const results = await Promise.all([submit(once), submit(once)]);
      assert.deepEqual(results.map(([status]) => status).sort(), [200, 400]);
    }
    await a("sessions", admin);
    if (!encrypted) {
      await a("admin/settings", { hours: 24, encrypted: true }, "PATCH");
      await a("sessions", admin);
      await init(a, admin);
      await a("admin/settings", { hours: 24, encrypted: false }, "PATCH");
      await a("sessions", admin);
    }
    const recovery = encrypted ? await init(a, admin) : null;
    for (const cursor of ["123/a", "1:bad/a", "1:123/", "1:123/a/b"])
      await a(
        "gallery?cursor=" + encodeURIComponent(cursor),
        undefined,
        "GET",
        400,
      );
    const input = {
      request: randomUUID(),
      items: [{ kind: "image", name: "test.png", group: "" }],
    };
    await a("imports", input, "POST", 422);
    input.items[0].group = "bare";
    await a("imports", { ...input, processing: {} }, "POST", 400);
    assert.equal((await a("imports")).total, 0);
    await a("admin/users", user);
    await b("sessions", user);
    await b("gallery", undefined, "GET", 403);
    user.password = password();
    await b("me/password", { password: user.password });
    await b("sessions", user);
    if (encrypted) await init(b, user);
    await b("admin/users", user, "POST", 403);
    const src = fixture();
    const asset = await importFile(a, src, "x.png", "new:海岸");
    await a(
      "admin/settings",
      { hours: 24, encrypted: !encrypted },
      "PATCH",
      409,
    );
    const album = (await a("gallery")).items[0];
    assert.equal(album.title, "海岸");
    assert.equal(album.count, 1);
    const detail = await a("collections/" + album.id);
    assert.equal(detail.items[0].id, asset);
    await a("collections/" + album.id + "/tags", { tags: ["精选"] }, "PUT");
    assert.equal((await a("gallery?view=assets&tagIds=精选")).items.length, 0);
    assert.equal(
      (await a("gallery?view=assets&tagIds=精选&includeCollectionTags=true"))
        .items.length,
      1,
    );
    await a(
      "collections",
      {
        title: "不会保留",
        creator: "临时作者",
        tags: ["正常", "长".repeat(43)],
      },
      "POST",
      400,
    );
    assert.equal((await a("collections")).items.length, 1);
    assert.equal((await a("creators")).items.length, 0);
    const dup = await a("collections", { title: "同一张照片", tags: ["春日"] });
    assert.deepEqual(Object.keys(dup), ["id"]);
    assert.deepEqual((await a("collections/" + dup.id)).tags, ["春日"]);
    await a(
      "collections/" + dup.id + "/items",
      { items: [asset], revision: 0 },
      "PUT",
    );
    assert.equal((await a("gallery?view=assets")).items.length, 1);
    const share = await a("collections/" + album.id + "/shares", {
      username: user.username,
    });
    const grant = "?grant=" + share.id;
    const summary = "shared?summary=true&collectionId=";
    assert.deepEqual(await b("shared?summary=true"), {
      hasShared: true,
      grant: null,
    });
    assert.deepEqual(await b(summary + album.id), {
      hasShared: true,
      grant: share.id,
    });
    assert.deepEqual(await b(summary + dup.id), {
      hasShared: true,
      grant: null,
    });
    assert.deepEqual(await a(summary + album.id), {
      hasShared: false,
      grant: null,
    });
    const path = "assets/" + asset;
    const orig = await b(path + "/playback" + grant);
    const link = path + "/variants/" + orig.id;
    assert.deepEqual(
      await b(link + grant, undefined, "GET", 206, { range: "bytes=1-35" }),
      src.subarray(1, 36),
    );
    await b(link, undefined, "GET", 404);
    await c(link + grant, undefined, "GET", 401);
    await b(
      "collections/" + album.id,
      { title: "修改", revision: 0 },
      "PATCH",
      404,
    );
    assert.equal((await b("shared")).items.length, 1);
    await other("sessions", admin);
    await a("vault/lock", {});
    await other("gallery", undefined, "GET", 401);
    await b(path + "/playback" + grant);
    await service.restart();
    await b("sessions", user);
    await b(path + "/playback" + grant);
    if (encrypted) {
      admin.password = password();
      await a("vault/recover", { ...admin, recovery });
    }
    await a("sessions", admin);
    await a(
      "collections/" + album.id + "/shares/" + share.id,
      undefined,
      "DELETE",
    );
    await b(link + grant, undefined, "GET", 404);
    assert.deepEqual(await b(summary + album.id), {
      hasShared: false,
      grant: null,
    });
    if (encrypted)
      for (const file of await objectFiles(service.data)) {
        assert.equal(
          (await readFile(file)).includes(src.subarray(0, 32)),
          false,
        );
      }
    await a(path, { title: "Renamed" }, "PATCH");
    const group = "collections/" + album.id;
    const exclusive = await importFile(a, src, "exclusive.png", "");
    const unrelated = await importFile(a, src, "unrelated.png", "");
    const before = await a(group);
    assert.equal(before.items[0].filename, "x.png");
    assert.equal(before.items[0].title, "Renamed");
    await a(
      group + "/items",
      { items: [asset, exclusive], revision: before.revision },
      "PUT",
    );
    const deletion = group + "?deleteExclusiveAtRevision=";
    await a(deletion + before.revision, undefined, "DELETE", 409);
    const current = await a(group);
    assert.equal(current.items.length, 2);
    await b(deletion + current.revision, undefined, "DELETE", 404);
    const version = await a("assets/" + exclusive + "/playback");
    await a(deletion + current.revision, undefined, "DELETE");
    await a("assets/" + exclusive + "/playback", undefined, "GET", 404);
    const files = await objectFiles(service.data);
    assert(
      !files.some((file) => basename(file) === version.id.replaceAll("-", "")),
    );
    assert.equal((await a("collections/" + dup.id)).items[0].id, asset);
    const all = (await a("gallery?view=assets")).items;
    assert.deepEqual(all.map((x) => x.id).sort(), [asset, unrelated].sort());
    assert.equal(all.find((x) => x.id === asset).filename, "x.png");
    await a("collections/" + dup.id, undefined, "DELETE", 400);
    assert.equal((await a("collections/" + dup.id)).items[0].id, asset);
    await a(path + "/playback");
    console.log(
      "PASS",
      encrypted ? "encrypted" : "plain",
      "account, upload, tags, cross-session, sharing, Range, lock, restart, revoke",
    );
  } finally {
    await service.close();
  }
}
await run(false);
await run(true);
