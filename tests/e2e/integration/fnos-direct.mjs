// Run with an optional old executable to also exercise upgrades mid-copy.
import assert from "node:assert/strict";

import { execFileSync } from "node:child_process";
import { hash, randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import {
  client,
  fixture,
  password,
  server,
  importFile,
} from "../support/api.mjs";

async function until(get, ready) {
  for (let i = 0; i < 2400; i++) {
    const v = await get();
    if (ready(v)) return v;
    await sleep(25);
  }
  throw Error("timeout: " + JSON.stringify(await get()));
}
async function run(encrypted, legacy) {
  const root = await mkdtemp(join(tmpdir(), "yo-direct-test-"));
  Object.assign(process.env, {
    YOCHACHA_FPK: "1",
    TRIM_APPDEST: root,
    TRIM_API_TOKEN: "",
    TRIM_DATA_ACCESSIBLE_PATHS: root,
  });
  const s = await server(0, legacy);
  let db;
  try {
    const a = client(s.base),
      user = { username: "admin", password: password() };
    await a("setup", { ...user, locale: "zh-CN", encrypted });
    await a("sessions", user);
    if (encrypted) {
      const { recovery } = await a("vault/setup", user);
      await a("vault/verify-recovery", { recovery });
    }
    const file = fixture(),
      folder = join(root, "pictures");
    await mkdir(folder);
    const count = legacy ? 512 : 73;
    for (let i = 0; i < count; i++)
      await writeFile(join(folder, i + ".png"), file, { mode: 0o400 });
    const open = () =>
      new DatabaseSync(join(s.data, "library.sqlite"), { readOnly: true });
    db = open();
    const value = (sql, ...args) =>
      Object.values(db.prepare(sql).get(...args))[0];
    const start = async (
      path,
      format = "webp",
      group = "new:" + path,
      catalog,
    ) => {
      const source = (await a("fnos/roots")).items[0].source;
      const scan = await a("fnos/scans", { items: [{ ...source, path }] });
      const req = {
        scan: scan.id,
        request: randomUUID(),
        order: Array.from({ length: scan.total }, (_, i) => i),
        processing: { image: { format } },
        destinations: [{ folder: path, group, catalog }],
      };
      const { id } = await a("fnos/imports", req);
      assert.equal((await a("fnos/imports", req)).id, id);
      return id;
    };
    const task = await start("pictures");
    const status = async (id = task) =>
      (await a("fnos/imports")).items.find((t) => t.id === id);
    const path = "fnos/imports/" + task;
    const discard = (id) =>
      "job-batches/" + encodeURIComponent("fnos:" + id) + "/discard";
    if (legacy) {
      await until(
        () => status(),
        (t) => t.copied > 0,
      );
    } else {
      const running = await until(
        () => status(),
        (t) => t.submitted >= 32 && t.copied >= 3,
      );
      assert(running.stages.some((item) => item.stage === "ready"));
      assert(running.stages.every((item) => item.title.endsWith(".png")));
      assert.equal(
        value("SELECT count(*) FROM variants WHERE purpose='source'"),
        0,
      );
      assert.equal(value("SELECT count(*) FROM assets WHERE visible=1"), 32);
    }
    db.close();
    db = undefined;
    await s.stop();
    const offline = new DatabaseSync(join(s.data, "library.sqlite"));
    const original = offline
      .prepare("SELECT count(*) n FROM variants WHERE purpose='source'")
      .get().n;
    let reusable;
    if (legacy) assert(original > 0);
    else {
      // Inject corruption in one unpublished bundle. Successful recovery must
      // revalidate every persisted object instead of trusting its ready flag.
      const ready = offline
        .prepare("SELECT asset FROM fnos_ready LIMIT 1")
        .get();
      assert(ready);
      offline
        .prepare(
          "UPDATE integrity SET digest=zeroblob(32) WHERE id=(SELECT id FROM variants WHERE asset=? AND purpose='candidate')",
        )
        .run(ready.asset);
      // A second, intact bundle must not depend on reopening the source.
      reusable = offline
        .prepare("SELECT asset FROM fnos_ready WHERE asset<>? LIMIT 1")
        .get(ready.asset).asset;
      offline
        .prepare("UPDATE fnos_items SET stamp='obsolete' WHERE asset=?")
        .run(reusable);
      // Missing readiness metadata is not proof of an old-style source copy.
      assert.equal(
        offline
          .prepare(
            "DELETE FROM fnos_ready WHERE asset=(SELECT asset FROM fnos_ready WHERE asset NOT IN (?,?) LIMIT 1)",
          )
          .run(ready.asset, reusable).changes,
        1,
      );
    }
    offline.close();
    await s.restart();
    db = open();
    await a("sessions", user);
    assert.equal((await status()).state, "waiting");
    const reader = client(s.base);
    let share, album;
    if (!legacy) {
      const member = { username: "reader", password: password() };
      await a("admin/users", member);
      await reader("sessions", member);
      member.password = password();
      await reader("me/password", { password: member.password });
      await reader("sessions", member);
      if (encrypted) {
        const { recovery } = await reader("vault/setup", member);
        await reader("vault/verify-recovery", { recovery });
      }
      album = (await a("collections")).items[0];
      share = await a("collections/" + album.id + "/shares", {
        username: member.username,
      });
    }
    await a(path + "/authorize", {});
    const result = await until(
      () => status(),
      (t) => t.state !== "running",
    );
    if (!legacy) {
      assert.equal(result.state, "partial", JSON.stringify(result));
      assert.equal(result.failed, 2);
      assert.equal(result.submitted, count - 2);
      const failed = (await a(path)).items;
      assert.equal(failed.length, 2);
      for (const item of failed) {
        assert.equal(item.reason, "输出验证失败");
        await a(path + "/retry", { asset: item.asset });
        await until(
          () => status(),
          (t) => t.state !== "running",
        );
      }
      assert.equal((await status()).state, "done");
      // Both the resumed segment and the explicit retry inherit this share.
      for (const asset of [reusable, ...failed.map((item) => item.asset)]) {
        const url = "assets/" + asset,
          access = "?grant=" + share.id;
        const version = await reader(url + "/playback" + access);
        const bytes = await reader(url + "/variants/" + version.id + access);
        assert.equal(
          hash("sha256", bytes).toUpperCase(),
          value(
            "SELECT hex(digest) FROM integrity JOIN variants USING(id) WHERE asset=? AND purpose='main'",
            asset,
          ),
        );
      }
    }
    assert.equal((await status()).submitted, count);
    assert.equal(
      value(
        "SELECT count(*) FROM collection_items JOIN fnos_items USING(asset) WHERE original_position=ordinal",
      ),
      count,
    );
    await until(
      () => value("SELECT count(*) FROM assets WHERE visible=1"),
      (n) => n === count,
    );
    assert.equal(
      value(
        "SELECT count(*) FROM variants WHERE purpose IN ('source','candidate')",
      ),
      0,
    );
    assert.equal(value("SELECT count(*) FROM fnos_ready"), 0);
    assert.equal(
      value(
        "SELECT count(*) FROM fnos_items WHERE stamp<>'' OR path<>'' OR root<>''",
      ),
      0,
    );
    if (legacy) {
      console.log("upgraded", original, "copied images");
      return;
    }
    // An explicit existing destination always needs the current audience,
    // even for a request from a client that omitted the catalog entirely.
    await mkdir(join(root, "append"));
    await writeFile(join(root, "append", "one.png"), file);
    const append = await start("append", "webp", "existing:" + album.id);
    const refused = await until(
      () => status(append),
      (t) => t.state !== "running",
    );
    assert.equal(refused.state, "blocked");
    assert.equal(refused.cause, "other");
    assert.equal(refused.submitted, 0);
    assert.equal(refused.error, "共享范围已变化，请重新确认");
    await a("fnos/imports/" + append, undefined, "DELETE");
    assert.equal(value("SELECT count(*) FROM fnos_ready"), 0);
    assert.equal(value("SELECT count(*) FROM assets WHERE visible=1"), count);
    // Full-task discard can shrink after confirmation but must never expand.
    const next = await start("pictures");
    const endpoint = discard(next);
    const plan = await a(endpoint + "?all=true");
    assert.equal(plan.assets.length, count);
    await until(
      () => status(next),
      (t) => t.submitted >= 32,
    );
    await a(endpoint, plan);
    const submitted = (await status(next)).submitted;
    assert(submitted >= 32 && submitted < count);
    assert.equal(
      value("SELECT count(*) FROM assets WHERE visible=1"),
      count + submitted,
    );
    await until(
      () => value("SELECT count(*) FROM staging"),
      (n) => n === 0,
    );
    const broken = join(root, "broken");
    await mkdir(broken);
    await writeFile(join(broken, "a.png"), file.subarray(0, 25));
    await writeFile(join(broken, "b.png"), file);
    const partial = await start("broken", "original");
    await until(
      () => status(partial),
      (t) => t.state === "partial",
    );
    const errorPlan = await a(discard(partial) + "?all=false");
    assert.equal(errorPlan.assets.length, 1);
    await a(discard(partial), { ...errorPlan, assets: [] }, "POST", 409);
    await a(discard(partial), errorPlan);
    assert.equal(value("SELECT count(*) FROM fnos_items WHERE submitted=0"), 0);
    assert.equal(
      value(
        "SELECT hex(digest) FROM integrity JOIN variants v USING(id) JOIN fnos_items f ON v.asset=f.asset WHERE task=? AND purpose='main'",
        partial,
      ),
      hash("sha256", file).toUpperCase(),
    );
    // Confirmed sharing applies to the original bytes of a protected image.
    // An oversized sibling must remain unpublished and independently discardable.
    const special = join(root, "special");
    await mkdir(special);
    const gif = execFileSync("ffmpeg", [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=s=100x100:d=0.3:r=10",
      "-f",
      "gif",
      "pipe:1",
    ]);
    const wide = execFileSync("ffmpeg", [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=black:s=16386x16",
      "-frames:v",
      "1",
      "-c:v",
      "png",
      "-f",
      "image2pipe",
      "pipe:1",
    ]);
    await writeFile(join(special, "animated.gif"), gif, { mode: 0o400 });
    await writeFile(join(special, "wide.png"), wide, { mode: 0o400 });
    const { audience } = (await a("collections")).items.find(
      (c) => c.id === album.id,
    );
    assert(audience);
    const specialTask = await start("special", "webp", "existing:" + album.id, {
      audience,
    });
    const protectedResult = await until(
      () => status(specialTask),
      (t) => t.state !== "running",
    );
    assert.equal(
      protectedResult.state,
      "partial",
      JSON.stringify(protectedResult),
    );
    assert.equal(protectedResult.submitted, 1);
    assert.equal(
      (await a("fnos/imports/" + specialTask)).items[0].reason,
      "图片尺寸过大，超出处理上限",
    );
    const kept = value(
      "SELECT j.asset FROM jobs j JOIN fnos_items f USING(asset) WHERE f.task=? AND j.outcome='kept' AND j.notice IS NOT NULL",
      specialTask,
    );
    const shared = "assets/" + kept,
      auth = "?grant=" + share.id;
    const playback = await reader(shared + "/playback" + auth);
    assert.deepEqual(
      await reader(shared + "/variants/" + playback.id + auth),
      gif,
    );
    const drop = discard(specialTask);
    await a(drop, await a(drop + "?all=false"));
    assert.deepEqual(await readFile(join(special, "wide.png")), wide);
    const avif = join(root, "avif");
    await mkdir(avif);
    const small = execFileSync("ffmpeg", [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=s=96x64",
      "-frames:v",
      "1",
      "-c:v",
      "png",
      "-f",
      "image2pipe",
      "pipe:1",
    ]);
    const id = await importFile(a, small, "sample.png", "", "image", {
      image: { format: "avif" },
    });
    const track = await a("assets/" + id + "/playback");
    assert.equal(track.mime, "image/avif");
    await writeFile(
      join(avif, "still.avif"),
      await a("assets/" + id + "/variants/" + track.id),
    );
    const av = await start("avif");
    const done = await until(
      () => status(av),
      (t) => t.state !== "running",
    );
    assert.equal(done.state, "done", JSON.stringify(done));
    assert.equal(
      value(
        "SELECT mime FROM variants v JOIN fnos_items f ON v.asset=f.asset WHERE task=? AND purpose='main'",
        av,
      ),
      "image/webp",
    );
    for (let i = 0; i < count; i++)
      assert.deepEqual(await readFile(join(folder, i + ".png")), file);
    console.log(
      "direct: restart, verification, retry, ordering, discard, original and AVIF input OK",
      encrypted,
    );
  } finally {
    db?.close();
    await s.close();
    await rm(root, { recursive: true, force: true });
  }
}
for (const encrypted of [false, true]) await run(encrypted);
if (process.argv[2]) await run(false, resolve(process.argv[2]));
