// Offline, read-only inventory. Never opens the object store for writing.
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
const path = process.argv[2];
if (!path) throw Error("请传入停机副本 library.sqlite 的路径");
const db = new DatabaseSync(path, { readOnly: true });
try {
  db.exec("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; BEGIN");
  const { user_version: schema } = db.prepare("PRAGMA user_version").get();
  if (schema < 4 || schema > 14) throw Error("仅支持数据库 v4 至 v14");
  const inventory = db
    .prepare(
      "SELECT purpose,count(*) objects,sum(size) bytes FROM variants GROUP BY purpose ORDER BY purpose",
    )
    .all();
  const tasks = db
    .prepare("SELECT state,count(*) count FROM jobs GROUP BY state")
    .all();
  const pending = db
    .prepare("SELECT count(*) count FROM imports WHERE state='open'")
    .get().count;
  // Share the selection query with the migration, so estimates use identical precedence.
  const sql = readFileSync(
    new URL("../apps/api/migrations/007_single_file.sql", import.meta.url),
    "utf8",
  );
  const candidates =
    schema >= 7
      ? "SELECT asset,selected FROM legacy_media"
      : sql.split("INSERT INTO legacy_media(asset,selected)")[1].split(";")[0];
  const estimate = db
    .prepare(
      `WITH plan(asset,selected) AS (${candidates})
 SELECT count(*) pendingVerification,count(*)-count(selected) missingCandidate,
 coalesce(sum((SELECT sum(v.size) FROM variants v WHERE v.asset=p.asset AND v.id<>p.selected AND v.purpose<>'thumb')),0) reclaimableBytes
 FROM plan p`,
    )
    .get();
  const failed =
    schema >= 7
      ? db
          .prepare("SELECT asset FROM legacy_media WHERE failed=1")
          .all()
          .map((x) => x.asset)
      : [];
  console.log(
    JSON.stringify(
      { schema, inventory, tasks, openImports: pending, ...estimate, failed },
      null,
      2,
    ),
  );
} finally {
  db.close();
}
