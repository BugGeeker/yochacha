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

for (const encrypted of [false, true]) {
  const service = await server(0);
  const api = client(service.base),
    reader = client(service.base);
  const owner = { username: "owner", password: password() },
    guest = { username: "guest", password: password() };
  async function setup(req, account) {
    if (!encrypted) return;
    await req("vault/verify-recovery", await req("vault/setup", account));
  }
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

    const image = fixture();
    const a = await importFile(api, image, "a.png", "");
    const v = await importFile(api, fixture(true), "clip.mp4", "", "video");
    const category = await api("categories", {
      name: "画刊",
      presentation: "periodical",
    });
    const album = (
      await api("collections", {
        title: "海岸",
        category: category.id,
        issue: 7,
      })
    ).id;
    const path = "collections/" + album;
    await api(path + "/items", { items: [a, v], revision: 0 }, "PUT");
    const before = await api(path);
    const db = new DatabaseSync(join(service.data, "library.sqlite"), {
      readOnly: true,
    });
    const media = () =>
      db.prepare("SELECT id,asset,size FROM variants ORDER BY id").all();
    const originals = media();
    const likes = (await api("favorites"))[0].id;
    const other = (await reader("favorites"))[0].id;
    const x = (await api("favorites", { name: "年度御姐" })).id;
    const y = (await api("favorites", { name: "精选" })).id;
    const change = (id, kind, add = [], remove = [], grant) => ({
      id,
      kind,
      add,
      remove,
      grant,
    });
    const search = async (req, body = {}) =>
      (await req("favorites/search", body)).items;
    const add = change(a, "image", [likes, x, y]);
    await Promise.all([
      api("favorites/change", add),
      api("favorites/change", add),
    ]);
    const second = client(service.base);
    await second("sessions", owner);
    assert.deepEqual(
      (await second("favorites")).map((f) => f.count),
      [1, 1, 1],
    );
    assert.equal((await search(second)).length, 1);
    await api("favorites/change", change(a, "image", [], [likes]));
    assert.deepEqual(
      (await second("favorites/status", { ids: [a] }))
        .map((i) => i.folder)
        .sort(),
      [x, y].sort(),
    );
    await api("favorites/" + likes, undefined, "DELETE", 404);
    await api("favorites/" + likes, { name: "x" }, "PUT", 404);
    await reader("favorites/" + x, { name: "x" }, "PUT", 404);
    await reader("favorites/" + x, undefined, "DELETE", 404);
    await reader("favorites/search", { folder: x }, "POST", 404);
    await reader("favorites/change", change(a, "image", [other]), "POST", 404);
    assert.deepEqual(await reader("favorites/status", { ids: [a] }), []);
    await api(
      "favorites/change",
      change(a, "image", [likes, other]),
      "POST",
      404,
    );
    assert.equal((await api("favorites"))[0].count, 0);
    await api("favorites/change", change(v, "video", [x, likes]));
    await api("favorites/change", change(album, "collection", [x]));
    assert.equal(
      (await search(api, { kind: "video", source: "own" }))[0].id,
      v,
    );
    const [savedAlbum] = await search(api, { query: "海岸", order: "name" });
    assert.equal(savedAlbum.id, album);
    assert.equal(savedAlbum.category, category.id);
    assert.equal(savedAlbum.issue, 7);
    assert(!("filename" in savedAlbum));
    assert.deepEqual(
      (await search(api, { order: "oldest" })).map((c) => c.id),
      [a, v, album],
    );
    const move = { source: x, destination: y, ids: [a, v] };
    await api("favorites/move", { ...move, ids: [a, password()] }, "POST", 404);
    assert.equal((await search(api, { folder: x })).length, 3);
    await api("favorites/move", move);
    assert.equal((await search(api, { folder: y })).length, 2);
    assert.equal((await search(api, { folder: likes }))[0].id, v);
    await api("favorites/" + y, { name: "新名字" }, "PUT");
    await api("favorites/" + y, undefined, "DELETE");
    assert.deepEqual(media(), originals);
    assert.deepEqual(
      (await api(path)).items.map((c) => c.id),
      before.items.map((c) => c.id),
    );
    const grant = (await api(path + "/shares", { username: guest.username }))
      .id;
    for (const [target, kind] of [
      [a, "image"],
      [album, "collection"],
      [v, "video"],
    ]) {
      await reader(
        "favorites/change",
        change(target, kind, [other], [], grant),
      );
    }
    const shared = await search(reader, { source: "shared" });
    assert.equal(shared.length, 3);
    assert(
      shared.every(
        (c) =>
          c.grant === grant &&
          !c.filename &&
          !c.tags.length &&
          !("category" in c) &&
          !("issue" in c),
      ),
    );
    const card = shared.find((c) => c.id === a);
    const prefix = "assets/" + a + "/variants/";
    const suffix = "?grant=" + grant;
    const urls = [
      prefix + card.thumbnail + suffix,
      prefix + card.mainImage + suffix,
      prefix + card.mainImage + suffix + "&reading=960",
    ];
    for (const url of urls) assert((await reader(url)).length);
    await api(path + "/shares/" + grant, undefined, "DELETE");
    for (const url of urls) await reader(url, undefined, "GET", 404);
    assert.deepEqual(await search(reader), []);
    assert.deepEqual(await reader("favorites"), [
      { id: other, name: null, count: 0, preview: null },
    ]);
    await reader(
      "favorites/change",
      change(a, "image", [other], [], grant),
      "POST",
      404,
    );
    const newGrant = (await api(path + "/shares", { username: guest.username }))
      .id;
    assert.equal((await search(reader)).length, 0);
    await reader("favorites/change", change(a, "image", [other], [], newGrant));
    const revision = (await api(path)).revision;
    await api(path + "/items", { items: [v], revision }, "PUT");
    assert.equal((await search(reader)).length, 0);
    assert.equal((await search(api, { folder: x }))[0].count, 1);
    await api("favorites/change", change(a, "image", [x]));
    const c = (await api("gallery?view=assets")).items.find((c) => c.id === a);
    await api(
      "assets/" + a + "?membershipVersion=" + c.membershipVersion,
      undefined,
      "DELETE",
    );
    assert.deepEqual(await api("favorites/status", { ids: [a] }), []);
    assert.equal(
      db.prepare("SELECT count(*) n FROM favorites WHERE asset=?").get(a).n,
      0,
    );
    // Drive pagination with references only. Empty albums are valid favorites.
    const many = (await api("favorites", { name: "分页" })).id;
    const ids = [];
    for (let i = 0; i < 53; i++) {
      const { id } = await api("collections", {
        title: "page-" + String(i).padStart(2, "0"),
      });
      ids.push(id);
      await api("favorites/change", change(id, "collection", [many]));
    }
    for (const order of ["recent", "oldest", "name", "reverse"]) {
      const body = { folder: many, order, query: "PAGE-", kind: "collection" };
      const first = await api("favorites/search", body);
      const last = await api("favorites/search", {
        ...body,
        offset: first.items.length,
      });
      assert(first.more && !last.more);
      assert.deepEqual(
        [...first.items, ...last.items].map((c) => c.id),
        ["recent", "reverse"].includes(order) ? [...ids].reverse() : ids,
      );
    }
    assert.equal(
      (await api("favorites")).find((f) => f.id === many).preview.id,
      ids.at(-1),
    );
    db.close();
    console.log("PASS favorites", { encrypted });
  } finally {
    await service.close();
  }
}
