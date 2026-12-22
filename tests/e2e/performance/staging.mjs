// Measure startup on a disposable library with actual sharded files.
import { server } from "../support/api.mjs";
import { objectPath } from "../support/objects.mjs";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import assert from "node:assert/strict";

const count = Number(process.argv[2] ?? 10000);
assert(Number.isSafeInteger(count) && count > 0);
// The standalone service has no App Center deadline. Compare like hardware
// with an explicit regression budget when requested.
const budget = Number(process.argv[3] ?? 0);
assert(Number.isSafeInteger(budget) && budget >= 0);
process.env.YO_TEST_START_TIMEOUT_MS = String(budget || 300000);
const s = await server(0);
try {
  await s.stop();
  const path = join(s.data, "library.sqlite");
  const db = new DatabaseSync(path);
  const files = [];
  try {
    db.exec("BEGIN IMMEDIATE");
    const insert = db.prepare("INSERT INTO staging(id) VALUES (?)");
    for (let i = 0; i < count; i++) {
      const id = randomUUID(),
        file = objectPath(s.data, id);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, "data");
      insert.run(id);
      files.push(file);
    }
    db.exec("COMMIT");
  } finally {
    db.close();
  }
  const start = performance.now();
  await s.restart();
  const healthMs = Math.round(performance.now() - start);
  const check = new DatabaseSync(path, { readOnly: true });
  try {
    assert.equal(check.prepare("SELECT count(*) n FROM staging").get().n, 0);
  } finally {
    check.close();
  }
  assert(!files.some((f) => existsSync(f)));
  console.log({
    platform: process.platform,
    arch: process.arch,
    count,
    healthMs,
  });
  if (budget) assert(healthMs < budget, `Startup exceeded ${budget} ms`);
} finally {
  await s.close();
}
