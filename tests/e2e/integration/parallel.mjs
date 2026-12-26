import { server, client, fixture, password } from "../support/api.mjs";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";

const s = await server(4586);
const a = client(s.base);
const login = { username: "owner", password: password() };
const settings = (performance, workers, code = 200) =>
  a(
    "admin/settings",
    { encrypted: true, hours: 24, performance, workers },
    "PATCH",
    code,
  );
const status = () => a("status");
const jobs = async () => (await a("jobs?grouped=true")).activity;
try {
  await a("setup", { locale: "en-US", ...login, encrypted: true });
  await a("sessions", login);
  await a("vault/verify-recovery", await a("vault/setup", login));
  const { performance, parallelism } = await status();
  assert.equal(performance, "auto");
  assert(parallelism >= 1 && parallelism <= 8);
  const resources = () => a("admin/resources");
  const normal = await resources();
  assert(normal.capacity >= 1 && normal.capacity <= parallelism);
  assert(normal.budgetMib <= 8192);
  assert.equal(normal.busy, 0);
  assert.equal(normal.cpu, null);
  assert.equal(normal.reservedMib, 0);
  await settings("fast");
  const fast = await resources();
  assert.equal(fast.configured, parallelism);
  if (fast.hostMib && fast.availableMib != null)
    assert.equal(
      fast.budgetMib,
      Math.floor(Math.min(fast.hostMib, fast.containerMib ?? Infinity) * 0.8),
    );
  await s.restart();
  await a("sessions", login);
  assert.equal((await status()).performance, "fast");
  assert.equal((await resources()).budgetMib, fast.budgetMib);
  await settings("custom", 0, 400);
  await settings("custom", 9, 400);
  await settings("custom", 2);
  await settings("custom", undefined);
  assert.equal((await status()).workers, 2);
  const media = fixture();
  const batch = await a("imports", {
    request: password(),
    items: Array.from({ length: 6 }, (_, i) => ({
      kind: "image",
      name: i + ".png",
      group: "new:parallel",
    })),
    processing: { image: { format: "avif" } },
  });
  for (const id of batch.items)
    await a("imports/" + batch.id + "/items/" + id, media, "PUT");
  await a("imports/" + batch.id + "/commit", {});
  // Directory writes must queue behind import processing instead of surfacing
  // SQLite busy errors or failing the active batch.
  await Promise.all(
    Array.from({ length: 12 }, async (_, i) => {
      const creator = await a("creators", { name: "Concurrent creator " + i });
      const studio = await a("studios", { name: "Concurrent studio " + i });
      await Promise.all([
        a("creators/" + creator.id, undefined, "DELETE"),
        a("studios/" + studio.id, undefined, "DELETE"),
      ]);
    }),
  );
  const wait = async (check) => {
    const end = Date.now() + 120000;
    do {
      const stats = await jobs();
      if (check(stats)) return;
      await sleep(40);
    } while (Date.now() < end);
    assert.fail(JSON.stringify(await a("jobs")));
  };
  await wait(({ running }) => running === Math.min(2, parallelism));
  const live = await jobs();
  assert(live.encoding + live.waitingResources <= live.running);
  assert.equal(live.ready, 0);
  await a("vault/lock", {});
  await a("sessions", login);
  const after = (await a("jobs?batch=" + batch.id)).items;
  assert(after.some((j) => j.state === "waiting"));
  assert(after.every((j) => ["waiting", "done"].includes(j.state)));
  await settings("eco");
  await a("job-batches/" + batch.id + "/reauthorize", {});
  await wait(({ running }) => {
    assert(running <= 1);
    return running === 1;
  });
  await settings("custom", 2);
  await wait(({ running, queued }) => {
    assert(running <= 2);
    return !running && !queued;
  });
  const completed = await jobs();
  assert.equal(completed.encoding + completed.waitingResources, 0);
  const final = (await a("jobs?history=true")).items;
  assert.equal(final.length, 6);
  assert(
    final.every((j) => j.state === "done" && j.mime === "image/avif"),
    JSON.stringify(final),
  );
  const db = new DatabaseSync(join(s.data, "library.sqlite"), {
    readOnly: true,
  });
  try {
    assert.equal(
      db
        .prepare(
          "SELECT count(*) n FROM variants WHERE purpose='main' AND verified=1",
        )
        .get().n,
      6,
    );
    assert.equal(
      db
        .prepare(
          "SELECT count(*) n FROM variants WHERE purpose NOT IN ('main','thumb')",
        )
        .get().n,
      0,
    );
  } finally {
    db.close();
  }
  await s.restart();
  await a("sessions", login);
  assert.equal((await status()).performance, "custom");
  assert.equal((await status()).workers, 2);
  console.log(
    "PASS encrypted parallel processing, lock, reauthorization, live capacity and restart",
  );
} finally {
  await s.close();
}
