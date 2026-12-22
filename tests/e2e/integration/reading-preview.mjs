import { objectPath } from "../support/objects.mjs";
import { readingFixture } from "../support/reading-fixture.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import { setTimeout as wait } from "node:timers/promises";
import {
  client,
  fixture,
  importFile,
  password,
  published,
  server,
} from "../support/api.mjs";

const jpg = readingFixture();
for (const encrypted of [false, true]) {
  const s = await server(0),
    owner = client(s.base),
    guest = client(s.base);
  const login = { username: "owner", password: password() },
    viewer = { username: "guest", password: password() };
  const db = new DatabaseSync(join(s.data, "library.sqlite"));
  db.exec("PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON");
  try {
    await owner("setup", { ...login, locale: "zh-CN", encrypted });
    await owner("sessions", login);
    if (encrypted)
      await owner("vault/verify-recovery", await owner("vault/setup", login));
    await owner("admin/users", viewer);
    await guest("sessions", viewer);
    viewer.password = password();
    await guest("me/password", { password: viewer.password });
    await guest("sessions", viewer);
    if (encrypted)
      await guest("vault/verify-recovery", await guest("vault/setup", viewer));
    const id = await importFile(owner, jpg, "large.jpg", "new:Book", "image", {
      image: { format: "original" },
    });
    const album = "collections/" + (await owner("collections")).items[0].id;
    const main = await owner("assets/" + id + "/playback");
    const file = "assets/" + id + "/variants/" + main.id,
      reading = file + "?reading=960";
    const cache = () =>
      db
        .prepare(
          "SELECT id,wrapped FROM variants WHERE asset=? AND purpose='reader960'",
        )
        .get(id);
    const row = cache();
    const path = objectPath(s.data, row.id);
    const small = await owner(reading);
    assert.equal(small.toString("ascii", 8, 12), "WEBP");
    assert(small.length < jpg.length * 0.75);
    assert.equal(!!row.wrapped, encrypted);
    assert.equal(
      (await readFile(path)).includes(small.subarray(0, 32)),
      !encrypted,
    );
    const original = await published(owner, id);
    assert.equal(original.outcome, "kept");
    assert.equal(original.original, jpg.length);
    assert.equal(original.mainSize, jpg.length);
    assert(original.total > jpg.length + small.length);
    assert.deepEqual(await owner(file), jpg);
    assert.deepEqual(await owner(file + "?reading=999"), jpg);
    assert.deepEqual(
      await owner(reading, undefined, "GET", 206, { range: "bytes=0-15" }),
      jpg.subarray(0, 16),
    );
    assert.equal((await owner(album + "/items")).items[0].mainImage, main.id);
    await owner("assets/" + id + "/variants/" + row.id, undefined, "GET", 404);
    await guest(reading, undefined, "GET", 404);
    const share = await owner(album + "/shares", { username: viewer.username });
    const grant = "grant=" + share.id;
    const other = await importFile(owner, fixture(), "small.png", "new:Other");
    const thumb = (asset) =>
      db
        .prepare("SELECT id FROM variants WHERE asset=? AND purpose='thumb'")
        .get(asset)?.id;
    const a = thumb(id),
      b = thumb(other);
    const batch = "assets/thumbnails?versions=";
    const pair = b + "," + a;
    const frames = await owner(batch + pair);
    let offset = 0;
    for (const [asset, version] of [
      [other, b],
      [id, a],
    ]) {
      const bytes = await owner("assets/" + asset + "/variants/" + version);
      assert.equal(frames.readUInt32BE(offset), bytes.length);
      offset += 4;
      assert.deepEqual(frames.subarray(offset, offset + bytes.length), bytes);
      offset += bytes.length;
    }
    assert.equal(offset, frames.length);
    const cached = { "if-none-match": JSON.stringify(pair) };
    await owner(batch + pair, undefined, "GET", 304, cached);
    await guest(batch + pair, undefined, "GET", 404, cached);
    await guest(batch + pair + "&" + grant, undefined, "GET", 400);
    for (const ids of [
      a,
      a + "," + a,
      a + "," + main.id,
      a + "," + row.id,
      a + ",bad",
      pair + "," + pair + "," + a,
    ])
      await owner(batch + ids, undefined, "GET", 404);
    assert.deepEqual(await guest(reading + "&" + grant), small);
    assert.deepEqual(await guest(file + "?" + grant), jpg);
    const downloads = album + "/downloads",
      selection = { all: true, items: [], grant: share.id };
    const { token, request } = await guest(downloads + "/preview", selection);
    const ticket = await guest(downloads, { token, request, selection });
    const zip = join(s.data, "book.zip");
    await writeFile(zip, await guest(downloads + "/" + ticket.id));
    assert.deepEqual(execFileSync("unzip", ["-p", zip]), jpg);
    await writeFile(path, Buffer.from("damaged"));
    assert.deepEqual(await guest(reading + "&" + grant), jpg);
    assert.equal(cache().id, row.id);
    await owner(album + "/shares/" + share.id, undefined, "DELETE");
    await guest(reading + "&" + grant, undefined, "GET", 404);
    // Losing or damaging a disposable cache entry cannot break the master.
    assert.deepEqual(await owner(reading), jpg);
    for (let i = 0; i < 150 && cache()?.id === row.id; i++) await wait(100);
    const repairedReading = cache();
    assert(repairedReading && repairedReading.id !== row.id);
    assert.equal(!!repairedReading.wrapped, encrypted);
    assert.deepEqual(await owner(reading), small);
    db.prepare("DELETE FROM variants WHERE id=?").run(repairedReading.id);
    assert.deepEqual(await owner(reading), jpg);
    for (let i = 0; i < 150 && !cache(); i++) await wait(100);
    assert(cache(), "existing library backfill");
    assert.deepEqual(await owner(reading), small);
    // A broken frame must not return a partial success, and a repaired
    // thumbnail must invalidate the old group even on a conditional GET.
    const broken = objectPath(s.data, a);
    const raw = await readFile(broken);
    raw[2] ^= 1;
    await writeFile(broken, raw);
    await owner(batch + pair, undefined, "GET", 500);
    for (let i = 0; i < 150 && (!thumb(id) || thumb(id) === a); i++)
      await wait(100);
    assert(thumb(id) && thumb(id) !== a);
    await owner(batch + pair, undefined, "GET", 404, cached);
    const repaired = b + "," + thumb(id);
    await owner(batch + repaired);
    assert.deepEqual(await owner(file), jpg);
    // Compare the API to the downloaded plaintext, including same-format edits.
    for (const [image, expected] of [
      [{ format: "webp", maxWidth: 800 }, "transcoded"],
      [{ format: "original", maxWidth: 800, quality: 70 }, "resized"],
      [{ format: "original", quality: 70 }, "reencoded"],
    ]) {
      const asset = await importFile(owner, jpg, "edit.jpg", "", "image", {
        image,
      });
      const job = await published(owner, asset);
      const track = await owner("assets/" + asset + "/playback");
      const bytes = await owner("assets/" + asset + "/variants/" + track.id);
      const stored = await readFile(objectPath(s.data, track.id));
      assert.equal(job.original, jpg.length);
      assert.equal(job.outcome, expected);
      assert.equal(job.mainSize, bytes.length);
      assert(job.total > job.mainSize);
      assert.equal(stored.length > bytes.length, encrypted);
    }

    // Fail only the candidate's final verification in this disposable database.
    db.exec(`CREATE TRIGGER reject_candidate AFTER INSERT ON integrity
      WHEN EXISTS(SELECT 1 FROM variants WHERE id=NEW.id AND purpose='candidate')
      BEGIN UPDATE integrity SET digest=zeroblob(32) WHERE id=NEW.id; END;`);
    await owner("me/language", { locale: "zh-CN" }, "PATCH");
    const fallback = await importFile(owner, jpg, "retry.jpg", "", "image", {
      image: { format: "webp" },
    });
    db.exec("DROP TRIGGER reject_candidate");
    const job = await published(owner, fallback);
    assert.equal(job.outcome, "kept");
    assert.equal(job.notice, "转换结果无法验证");
    assert.equal(job.mainSize, jpg.length);
    const track = await owner("assets/" + fallback + "/playback");
    assert.deepEqual(
      await owner("assets/" + fallback + "/variants/" + track.id),
      jpg,
    );
    await owner("vault/lock", {});
    await owner(reading, undefined, "GET", 401);
    await owner(batch + repaired, undefined, "GET", 401, {
      "if-none-match": JSON.stringify(repaired),
    });
    console.log("reading cache OK", {
      encrypted,
      main: jpg.length,
      reading: small.length,
    });
  } finally {
    db.close();
    await s.close();
  }
}
