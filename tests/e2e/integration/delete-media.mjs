import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import {
  client,
  fixture,
  importFile,
  password,
  server,
} from "../support/api.mjs";
import { objectPath } from "../support/objects.mjs";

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
    const b = await importFile(api, image, "b.png", "");
    const c = await importFile(api, image, "c.png", "");
    const d = await importFile(api, image, "d.png", "");
    const coast = (await api("collections", { title: "海岸" })).id;
    const night = (await api("collections", { title: "夜景" })).id;
    const mixed = (await api("collections", { title: "混合" })).id;
    const coastPath = "collections/" + coast,
      nightPath = "collections/" + night,
      mixedPath = "collections/" + mixed;
    await api(coastPath + "/items", { items: [a, b], revision: 0 }, "PUT");
    await api(nightPath + "/items", { items: [c], revision: 0 }, "PUT");
    await api(mixedPath + "/items", { items: [a, c], revision: 0 }, "PUT");
    await api(
      coastPath,
      { title: "海岸", cover: a, revision: (await api(coastPath)).revision },
      "PATCH",
    );
    await api(
      nightPath,
      { title: "夜景", cover: c, revision: (await api(nightPath)).revision },
      "PATCH",
    );
    await api("assets/" + a + "/tags", { tags: ["标签"] }, "PUT");
    const share = await api(coastPath + "/shares", {
      username: guest.username,
    });
    assert.ok(await reader("assets/" + a + "/playback?grant=" + share.id));

    const cards = (await api("gallery?view=assets")).items;
    const deletion = (id, items = cards) =>
      "assets/" +
      id +
      "?membershipVersion=" +
      items.find((x) => x.id === id).membershipVersion;
    assert.deepEqual(
      cards
        .find((x) => x.id === a)
        .collectionTitles.slice()
        .sort(),
      ["海岸", "混合"].sort(),
    );
    assert.equal(cards.find((x) => x.id === d).collectionTitles, undefined);

    const coastBefore = await api(coastPath);
    const nightBefore = await api(nightPath);
    const mixedBefore = await api(mixedPath);
    const playback = await api("assets/" + a + "/playback");
    const thumb = coastBefore.items.find((x) => x.id === a).thumbnail;
    assert.ok(thumb);
    await reader(deletion(a), undefined, "DELETE", 404);

    assert.deepEqual(await api(deletion(a), undefined, "DELETE"), {
      ok: true,
    });
    await api(deletion(a), undefined, "DELETE", 404);
    assert.deepEqual(
      (await api("gallery?view=assets")).items.map((x) => x.id).sort(),
      [b, c, d].sort(),
    );

    const coastAfter = await api(coastPath);
    assert.deepEqual(
      coastAfter.items.map((x) => x.id),
      [b],
    );
    assert.equal(coastAfter.cover, null);
    assert.equal(coastAfter.effectiveCover, b);
    assert.equal(coastAfter.revision, coastBefore.revision + 1);
    const mixedAfter = await api(mixedPath);
    assert.deepEqual(
      mixedAfter.items.map((x) => x.id),
      [c],
    );
    assert.equal(mixedAfter.revision, mixedBefore.revision + 1);
    assert.equal((await api(nightPath)).revision, nightBefore.revision);

    assert.ok(await reader("assets/" + b + "/playback?grant=" + share.id));
    await reader(
      "assets/" + a + "/playback?grant=" + share.id,
      undefined,
      "GET",
      404,
    );
    await api("assets/" + a + "/playback", undefined, "GET", 404);
    assert(!existsSync(objectPath(service.data, playback.id)));
    assert(!existsSync(objectPath(service.data, thumb)));

    const db = new DatabaseSync(join(service.data, "library.sqlite"));
    db.exec("PRAGMA busy_timeout=5000");
    assert.equal(
      db.prepare("SELECT count(*) n FROM tags WHERE target=?").get(a).n,
      0,
    );
    assert.equal(
      db.prepare("SELECT count(*) n FROM collection_items WHERE asset=?").get(a)
        .n,
      0,
    );
    assert.equal(
      db.prepare("SELECT count(*) n FROM variants WHERE asset=?").get(a).n,
      0,
    );
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    db.close();

    // A second device attached the asset after the first opened its dialog.
    const later = (await api("collections", { title: "海岸" })).id;
    await api(
      "collections/" + later + "/items",
      { items: [d], revision: 0 },
      "PUT",
    );
    await api(deletion(d), undefined, "DELETE", 409);
    assert.equal((await api("collections/" + later)).items[0].id, d);
    assert.deepEqual(
      await api(
        deletion(d, (await api("gallery?view=assets")).items),
        undefined,
        "DELETE",
      ),
      {
        ok: true,
      },
    );
    const nightBeforeC = await api(nightPath);
    assert.deepEqual(
      await api(
        deletion(c, (await api("gallery?view=assets")).items),
        undefined,
        "DELETE",
      ),
      {
        ok: true,
      },
    );
    const nightAfterC = await api(nightPath);
    assert.deepEqual(nightAfterC.items, []);
    assert.equal(nightAfterC.cover, null);
    assert.equal(nightAfterC.revision, nightBeforeC.revision + 1);
    assert.deepEqual((await api(mixedPath)).items, []);
    assert.ok((await api("collections")).items.some((x) => x.id === night));

    await service.restart();
    await api("sessions", owner);
    await api("assets/" + b + "/playback");
    await api("assets/" + a + "/playback", undefined, "GET", 404);
    console.log("PASS delete media", { encrypted });
  } finally {
    await service.close();
  }
}
