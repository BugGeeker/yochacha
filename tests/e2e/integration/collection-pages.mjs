import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import assert from "node:assert/strict";
import { server, client, password } from "../support/api.mjs";
import { collection, asset, seedPages } from "../support/collection-pages.mjs";

const s = await server(0);
try {
  const { api, login } = await seedPages(s, 602);
  const db = new DatabaseSync(join(s.data, "library.sqlite"));
  db.exec(`
    PRAGMA busy_timeout=5000;
    UPDATE assets SET kind='video' WHERE position%7=0;
    UPDATE assets SET visible=0 WHERE position=301;
    UPDATE collections SET cover='${asset(555)}';
    INSERT INTO variants(id,asset,purpose,mime,size,verified) VALUES('thumb','${asset(555)}','thumb','image/webp',1,1);
    INSERT INTO cover_analysis(thumb,phase,x,y) VALUES('thumb','ready',0.4,0.6);
    INSERT INTO collections(id,owner,title,created) SELECT 'empty',id,'empty',2 FROM users;
  `);
  db.close();
  const path = "collections/" + collection,
    items = path + "/items";
  const read = (params = {}, status = 200) =>
    api(items + "?" + new URLSearchParams(params), undefined, "GET", status);
  const empty = await api("collections/empty/items");
  assert.equal(empty.total, 0);
  assert.deepEqual(empty.items, []);
  assert.equal(empty.nextCursor, null);
  for (const params of [
    { limit: 0 },
    { limit: 385 },
    { after: "junk" },
    { before: "a", around: "b" },
  ])
    await read(params, 400);
  const first = await read();
  assert.equal(first.items.length, 96);
  assert.equal(first.album.count, 601);
  assert.deepEqual(first.album.coverFocus, [0.4, 0.6]);
  assert.equal(first.album.cover, asset(555));
  const token = first.nextCursor;
  await read({ before: token }, 400);
  await read({ after: token + "c" }, 400);
  await api("collections/empty/items?after=" + token, undefined, "GET", 400);
  const other = client(s.base);
  await other("sessions", login);
  await other(items + "?after=" + token, undefined, "GET", 400);
  assert.deepEqual((await read({ around: asset(301) })).items, first.items);
  for (const mode of ["original", "manual", "global", "last"]) {
    if (mode === "last") {
      const global = (await read()).nextCursor;
      await api(
        "admin/settings",
        { videoPosition: "last", encrypted: false, hours: 24 },
        "PATCH",
      );
      await read({ after: global }, 409);
    } else if (mode !== "original") {
      const d = await api(path);
      const ordered = await api(
        path + "/order",
        {
          mode,
          revision: d.revision,
          assetIds: mode === "manual" ? d.items.map((c) => c.id).reverse() : [],
        },
        "PUT",
      );
      assert.equal(ordered.items.length, 601);
      await read({ after: token }, 409);
    }
    const ref = (await api(path)).items;
    let page = await read({ limit: 1 });
    const all = [...page.items];
    while (page.nextCursor) {
      page = await read({ after: page.nextCursor, limit: 97 });
      assert.equal(page.start, all.length);
      assert.equal(page.album, null);
      all.push(...page.items);
    }
    assert.deepEqual(all, ref);
    const back = [...page.items];
    while (page.previousCursor) {
      page = await read({ before: page.previousCursor, limit: 83 });
      back.unshift(...page.items);
      assert.equal(page.start, ref.length - back.length);
    }
    assert.deepEqual(back, ref);
    for (const i of [0, 50, 85, 86, 87, 301, 600]) {
      const at = await read({ around: ref[i].id, limit: 97 });
      assert.deepEqual(at.items, ref.slice(at.start, at.start + 97));
      assert.equal(at.items[i - at.start].id, ref[i].id);
      const one = await read({ around: ref[i].id, limit: 1 });
      assert.equal(one.start, i);
      assert.equal(!!one.nextCursor, i !== 600);
      assert.equal(!!one.previousCursor, i !== 0);
    }
  }
  // A reader only has one window. Download previews still enumerate every
  // visible item server-side and selected downloads can span distant pages.
  const media = new DatabaseSync(join(s.data, "library.sqlite"));
  media.exec(`
    PRAGMA busy_timeout=5000;
    BEGIN IMMEDIATE;
    INSERT INTO variants(id,asset,purpose,mime,size,verified)
    SELECT printf('22222222-0000-4000-8000-%012d',position), id, 'main',
      CASE WHEN kind='video' THEN 'video/mp4' ELSE 'image/jpeg' END,position+1,1 FROM assets;
    INSERT INTO zip_crc(version,crc) SELECT id,0 FROM variants WHERE purpose='main';
    COMMIT;
  `);
  media.close();
  const preview = path + "/downloads/preview";
  const whole = await api(preview, { all: true, items: [] });
  assert.equal(whole.count, 601);
  assert.equal(whole.bytes, (602 * 603) / 2 - 302);
  const selected = await api(preview, {
    all: false,
    items: [asset(601), asset(0)],
  });
  assert.equal(selected.count, 2);
  assert.equal(selected.bytes, 603);
  const guest = client(s.base);
  const member = { username: "visitor", password: password() };
  await api("admin/users", member);
  await guest("sessions", member);
  member.password = password();
  await guest("me/password", { password: member.password });
  await guest("sessions", member);
  const share = await api(path + "/shares", { username: member.username });
  const shared = items + "?grant=" + share.id;
  const sharedPage = await guest(shared + "&around=" + asset(300));
  const continuation = shared + "&after=" + sharedPage.nextCursor;
  const more = await guest(continuation);
  assert.equal(more.start, sharedPage.start + sharedPage.items.length);
  assert(
    more.items.every(
      (c) => c.grant === share.id && !("filename" in c) && !c.tags.length,
    ),
  );
  await api(path + "/shares/" + share.id, undefined, "DELETE");
  await guest(continuation, undefined, "GET", 404);

  const before = await read();
  const members = (await api(path)).items.map((c) => c.id);
  const removed = members.splice(420, 1)[0];
  await api(items, { revision: before.revision, items: members }, "PUT");
  await read({ after: before.nextCursor }, 409);
  const missing = await read({ around: removed });
  assert.equal(missing.total, 600);
  assert.equal(missing.start, 0);
  await api("vault/lock", {});
  await read({ after: missing.nextCursor }, 401);
  console.log(
    "PASS collection pages, ties, visibility, focus, bidirectional cursors, anchor rank, order, download selection, member removal, revocation and lock",
  );
} finally {
  await s.close();
}
