// Optional large-library check. Use a real SQLite database and restart mid-import.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { client, server, password } from "../support/api.mjs";
import { execFileSync } from "node:child_process";
const root = await mkdtemp(join(tmpdir(), "yo-bulk-"));
Object.assign(process.env, {
  TRIM_DATA_ACCESSIBLE_PATHS: root,
  TRIM_API_TOKEN: "",
  TRIM_APPDEST: root,
  YOCHACHA_FPK: "1",
});
const service = await server(0);
try {
  const a = client(service.base);
  const login = { username: "admin", password: password() };
  await a("setup", { locale: "zh-CN", encrypted: false, ...login });
  await a("sessions", login);
  const dir = join(root, "album");
  await mkdir(dir);
  const png = execFileSync("ffmpeg", [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "color=blue:s=16x16",
    "-frames:v",
    "1",
    "-c:v",
    "png",
    "-f",
    "image2pipe",
    "pipe:1",
  ]);
  const total = 12000;
  for (let i = 0; i < total; i += 100)
    await Promise.all(
      Array.from({ length: 100 }, (_, j) =>
        writeFile(join(dir, String(i + j).padStart(5, "0") + ".png"), png),
      ),
    );
  const source = (await a("fnos/roots")).items[0].source;
  const scan = await a("fnos/scans", { items: [{ ...source, path: "album" }] });
  assert.equal(scan.total, total);
  assert.equal(
    (await a("fnos/scans/" + scan.id + "?offset=11999")).items[0].name,
    "11999.png",
  );
  const missing = join(dir, "05000.png");
  await rm(missing);
  const task = await a("fnos/imports", {
    request: scan.id,
    scan: scan.id,
    order: Array.from({ length: total }, (_, i) => i),
    processing: {},
    destinations: [{ folder: "album", group: "new:bulk", creators: ["Test"] }],
  });
  const status = async () => (await a("fnos/imports")).items[0];
  await sleep(300);
  await service.restart();
  await a("sessions", login);
  assert.equal((await status()).state, "waiting");
  await a("fnos/imports/" + task.id + "/authorize", {});
  await a("sessions/current", undefined, "DELETE");
  await sleep(800);
  await a("sessions", login);
  for (let i = 0; i < 1800; i++) {
    const t = await status();
    if (i % 20 === 0) console.log(t);
    if (t.state !== "running") break;
    await sleep(500);
  }
  const partial = await status();
  assert.equal(partial.state, "partial", JSON.stringify(partial));
  assert.equal(partial.submitted, total - 1);
  assert.equal(partial.failed, 1);
  const url = "fnos/imports/" + task.id;
  const [failed] = (await a(url)).items;
  assert.equal(failed.path, "album/05000.png");
  await writeFile(missing, png);
  await a(url + "/retry", { asset: failed.asset });
  for (let i = 0; i < 300 && (await status()).state === "running"; i++)
    await sleep(200);
  const result = await status();
  assert.equal(result.submitted, total, JSON.stringify(result));
  assert.equal(result.state, "done");
  const sql =
    "SELECT count(DISTINCT collection),count(*),count(DISTINCT original_position),sum(original_position<>ordinal) FROM collection_items JOIN fnos_items USING(asset); SELECT count(*) FROM imports WHERE state='committed' AND NOT EXISTS(SELECT 1 FROM assets WHERE batch=imports.id AND visible=0); SELECT count(*) FROM variants WHERE purpose IN ('source','candidate');";
  assert.equal(
    execFileSync("sqlite3", [join(service.data, "library.sqlite"), sql], {
      encoding: "utf8",
    }).trim(),
    "1|12000|12000|0\n376\n0",
  );
  console.log(
    "fnOS 12000 files, restart, logout, ordered segments, one failed item retried and original order OK",
  );
} finally {
  await service.close();
  await rm(root, { recursive: true, force: true });
}
