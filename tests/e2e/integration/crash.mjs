import {
  server,
  client,
  password,
  importFile,
  fixture,
} from "../support/api.mjs";
import { randomUUID, randomBytes } from "node:crypto";
import assert from "node:assert/strict";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { writeFile, stat, unlink, rename } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
const s = await server(4492),
  a = client(s.base);
const disk = (id) => join(s.data, "objects", id.replaceAll("-", ""));
try {
  const owner = { username: "test", password: password() };
  await a("setup", { locale: "en-US", ...owner, encrypted: true });
  await a("sessions", owner);
  await a("vault/verify-recovery", await a("vault/setup", owner));
  const inputs = [fixture(), fixture(true)];
  const photo = await importFile(a, inputs[0], "test.png", "new:test");
  const album = (await a("collections")).items[0].id;
  const movie = await importFile(
    a,
    inputs[1],
    "test.mp4",
    "existing:" + album,
    "video",
  );
  const path = "collections/" + album;
  const cards = async () => (await a(path)).items;
  // Finish automatic cover selection before removing its inputs so the
  // pending/failed counts below isolate recovery, regardless of CPU speed.
  const idle = async () => {
    for (let i = 0; i < 120; i++) {
      if (!(await a("jobs")).covers.pending) break;
      await sleep(100);
    }
    assert.deepEqual((await a("jobs")).covers, { pending: 0, failed: 0 });
  };
  await idle();
  const before = await cards();
  const oldThumb = (id) => before.find((c) => c.id === id).thumbnail;
  const main = async (id) => (await a("assets/" + id + "/playback")).id;
  const stable = await Promise.all([main(photo), main(movie)]);
  await s.stop();
  const db = new DatabaseSync(join(s.data, "library.sqlite"));
  db.exec("PRAGMA foreign_keys=ON");
  // Simulate interruption on either side of unlinking retired objects.
  const staged = randomUUID(),
    gone = randomUUID(),
    unrelated = randomUUID();
  for (const id of [staged, gone])
    db.prepare("INSERT INTO staging VALUES(?)").run(id);
  for (const id of [staged, unrelated])
    await writeFile(disk(id), randomBytes(90));
  db.prepare("DELETE FROM variants WHERE id=?").run(oldThumb(photo));
  // An unresolved legacy main and a missing thumb represent one blocker.
  db.prepare(
    "INSERT INTO legacy_media(asset,selected,previous) VALUES(?,?,'original')",
  ).run(photo, stable[0]);
  db.prepare("UPDATE variants SET verified=0 WHERE id=?").run(stable[0]);
  const saved = disk(stable[0]) + ".held";
  await rename(disk(stable[0]), saved);
  db.close();
  for (const id of [photo, movie]) await unlink(disk(oldThumb(id)));
  await s.restart();
  for (const id of [staged, gone])
    await assert.rejects(stat(disk(id)), { code: "ENOENT" });
  await stat(disk(unrelated));
  await a("sessions", owner);
  for (let i = 0; i < 120; i++) {
    if ((await a("jobs")).covers.failed) break;
    await sleep(100);
  }
  assert.deepEqual((await a("jobs")).covers, { pending: 0, failed: 1 });
  await rename(saved, disk(stable[0]));
  await a("jobs/covers/retry", {});
  await a(
    "assets/" + movie + "/variants/" + oldThumb(movie),
    undefined,
    "GET",
    500,
  );
  for (let i = 0; i < 120; i++) {
    if (
      (await cards()).every(
        (c) => c.thumbnail && c.thumbnail !== oldThumb(c.id),
      )
    )
      break;
    await sleep(150);
  }
  for (const card of await cards()) {
    const index = card.id === photo ? 0 : 1;
    assert(card.thumbnail && card.thumbnail !== oldThumb(card.id));
    assert.equal(await main(card.id), stable[index]);
    const read = (id) => a("assets/" + card.id + "/variants/" + id);
    assert((await read(stable[index])).equals(inputs[index]));
    assert.equal(
      (await read(card.thumbnail)).subarray(8, 12).toString(),
      "WEBP",
    );
  }
  await idle();
  console.log(
    "PASS restart retirement journal and encrypted thumbnail/poster repair with unchanged mains",
  );
} finally {
  await s.close();
}
