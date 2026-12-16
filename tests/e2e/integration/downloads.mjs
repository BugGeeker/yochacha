import { objectPath } from "../support/objects.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { writeFile, rename } from "node:fs/promises";
import {
  loginBody,
  client,
  server,
  password,
  fixture,
  publishedBatch,
} from "../support/api.mjs";

async function run(encrypted) {
  const s = await server(0);
  const a = client(s.base),
    b = client(s.base);
  const owner = { username: "owner", password: password() },
    viewer = { username: "guest", password: password() };
  const db = (sql) =>
    execFileSync(
      "sqlite3",
      ["-cmd", ".timeout 5000", join(s.data, "library.sqlite"), sql],
      { encoding: "utf8" },
    ).trim();
  const vault = async (req, login) => {
    if (!encrypted) return;
    const { recovery } = await req("vault/setup", login);
    await req("vault/verify-recovery", { recovery });
  };
  try {
    await a("setup", { locale: "en-US", ...owner, encrypted });
    await a("sessions", owner);
    await vault(a, owner);
    await a("admin/users", viewer);
    await b("sessions", viewer);
    viewer.password = password();
    await b("me/password", { password: viewer.password });
    await b("sessions", viewer);
    await vault(b, viewer);
    const bytes = fixture();
    const batch = await a("imports", {
      processing: {},
      request: password(),
      items: ["秘密1.png", "秘密2.png", "秘密3.png"].map((name) => ({
        kind: "image",
        name,
        group: "new:相册",
      })),
    });
    for (const id of batch.items)
      await a("imports/" + batch.id + "/items/" + id, bytes, "PUT");
    await a("imports/" + batch.id + "/commit", {});
    await publishedBatch(a, batch);
    const [first, second, third] = batch.items;
    const cid = (await a("collections")).items[0].id;
    const collection = "collections/" + cid,
      path = collection + "/downloads",
      preview = path + "/preview";
    const all = { all: true, items: [] };
    const share = await a(collection + "/shares", {
      username: viewer.username,
    });
    const granted = { ...all, grant: share.id };
    const selected = { all: false, items: [third, first] };
    const confirm = async (req, selection) => {
      const { token, request } = await req(preview, selection);
      return { token, request, selection };
    };
    const english = await a(preview, selected);
    assert.equal(english.name, "相册-2-selected.zip");
    await a("me/language", { locale: "ja-JP" }, "PATCH");
    assert.equal((await a(preview, selected)).name, "相册-選択2件.zip");
    await a(
      path,
      { selection: selected, token: english.token, request: english.request },
      "POST",
      409,
    );
    await a("me/language", { locale: "en-US" }, "PATCH");
    const stale = await confirm(b, granted);
    for (const id of batch.items)
      await a("assets/" + id, { title: "山/海" }, "PATCH");
    await b(path, stale, "POST", 409);
    await b(preview, all, "POST", 404);
    await b(preview, { ...selected, grant: share.id }, "POST", 400);
    await a(preview, { all: false, items: [] }, "POST", 400);
    for (const items of [
      [first, first],
      [second, password()],
    ])
      await a(preview, { all: false, items }, "POST", 409);
    const summary = await a(preview, all);
    assert.equal(summary.count, 3);
    assert.equal(summary.bytes, bytes.length * 3);
    assert.equal(
      db(
        "select count(*) from zip_crc z join variants v on z.version=v.id where purpose='main'",
      ),
      "3",
    );
    const main = await a("assets/" + first + "/playback");
    const object = objectPath(s.data, main.id);
    await rename(object, object + ".missing");
    await a(path, await confirm(a, all), "POST", 500);
    assert.equal(db("select count(*) from zip_downloads"), "0");
    await rename(object + ".missing", object);
    db("delete from zip_crc");
    const input = await confirm(a, selected);
    const ticket = await a(path, input);
    assert.deepEqual(await a(path, input), ticket);
    assert.ok(Math.abs(ticket.expires - Date.now() / 1000 - 86400) < 10);
    const url = path + "/" + ticket.id;
    const full = await a(url);
    const file = join(s.data, "test.zip");
    await writeFile(file, full);
    execFileSync("python3", [
      "-c",
      `import zipfile,sys
z=zipfile.ZipFile(sys.argv[1])
assert z.namelist()==['001-秘密3.png','002-秘密1.png'],z.namelist()
assert z.testzip() is None`,
      file,
    ]);
    assert.deepEqual(
      execFileSync("unzip", ["-p", file]),
      Buffer.concat([bytes, bytes]),
    );
    await b(url, undefined, "GET", 404);
    const shared = path + "/" + (await b(path, await confirm(b, granted))).id;
    const sharedBytes = await b(shared);
    assert(!sharedBytes.includes("秘密"));
    assert(sharedBytes.includes("003-山-海.png"));
    await a(shared, undefined, "GET", 404);
    const head = async () => {
      const auth = await fetch(s.base + "/api/sessions", {
        method: "POST",
        headers: { "content-type": "application/json", "x-yochacha": "1" },
        body: JSON.stringify(await loginBody(s.base, owner)),
      });
      const cookie = auth.headers.get("set-cookie").split(";")[0];
      const r = await fetch(s.base + "/api/" + url, {
        method: "HEAD",
        headers: { cookie },
      });
      assert.equal(r.status, 200);
      assert.equal(r.headers.get("accept-ranges"), "bytes");
      assert.equal(Number(r.headers.get("content-length")), full.length);
      assert.equal(r.headers.get("content-type"), "application/zip");
      assert.match(r.headers.get("content-disposition"), /attachment/);
      const etag = r.headers.get("etag");
      assert.match(etag, /^"[0-9a-f]{64}"$/);
      return etag;
    };
    const tag = await head();
    await s.restart();
    await a(url, undefined, "GET", 401);
    await a("sessions", owner);
    await b("sessions", viewer);
    assert.equal(await head(), tag);
    const range = (range, status = 206, etag = tag) =>
      a(url, undefined, "GET", status, { range, "if-range": etag });
    for (const start of [
      1,
      113,
      full.indexOf("PK\x03\x04", 1),
      full.indexOf("PK\x01\x02"),
      full.length - 1,
    ]) {
      assert.deepEqual(
        await range("bytes=" + start + "-"),
        full.subarray(start),
      );
    }
    assert.deepEqual(await range("bytes=2-67"), full.subarray(2, 68));
    assert.deepEqual(await range("bytes=-22"), full.subarray(-22));
    await range("bytes=" + full.length + "-", 416);
    assert.deepEqual(await range("bytes=100-", 200, '"old"'), full);
    assert.deepEqual(
      await b(shared, undefined, "GET", 206, { range: "bytes=100-" }),
      sharedBytes.subarray(100),
    );
    await a(collection + "/shares/" + share.id, undefined, "DELETE");
    await b(shared, undefined, "GET", 404, { range: "bytes=100-" });
    const whole = path + "/" + (await a(path, await confirm(a, all))).id;
    await a(
      collection + "/items",
      {
        items: [first, third],
        revision: (await a(collection)).revision,
      },
      "PUT",
    );
    await a(whole, undefined, "GET", 404, { range: "bytes=-22" });
    assert.deepEqual(await range("bytes=100-"), full.subarray(100));
    db("update zip_downloads set expires=unixepoch()");
    await a(url, undefined, "GET", 404);
    console.log(
      "ZIP preview, ordering, CRC, authorization, restart, ranges and expiry passed",
      { encrypted },
    );
  } finally {
    await s.close();
  }
}
await run(false);
await run(true);
