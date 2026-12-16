import { objectPath } from "../support/objects.mjs";
import { setup } from "../support/cover-fixture.mjs";
import { backupTask, server, client, password } from "../support/api.mjs";
import { execFileSync as exec } from "node:child_process";

import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { rename } from "node:fs/promises";
import { createHash } from "node:crypto";
const binary = process.argv[2];
if (!binary) throw Error("请指定 v4 服务端可执行文件路径");
for (const encrypted of [false, true]) {
  const s = await server(4474, binary),
    a = client(s.base);
  const db = join(s.data, "library.sqlite");
  const sql = (q) => exec("sqlite3", ["-readonly", db, q]).toString().trim();
  try {
    const {
      login,
      backupPassword,
      cid,
      img,
      video,
      other,
      first,
      thumb,
      maxGray,
    } = await setup(s, a, encrypted, s.token);
    assert.equal(maxGray, 0);
    const guest = client(s.base),
      recipient = { username: "viewer", password: password() };
    await a("admin/users", recipient);
    await guest("sessions", recipient);
    recipient.password = password();
    await guest("me/password", { password: recipient.password });
    await guest("sessions", recipient);
    if (encrypted)
      await guest(
        "vault/verify-recovery",
        await guest("vault/setup", recipient),
      );
    const path = "collections/" + cid;
    await a(path + "/tags", { tags: ["夜色"] }, "PUT");
    const order = [img, video, first];
    await a(
      path + "/order",
      { mode: "manual", revision: (await a(path)).revision, assetIds: order },
      "PUT",
    );
    const grant = await a(path + "/shares", { username: recipient.username });

    const { taskId } = await a("admin/backups", {
      mode: "server",
      password: login.password,
      ...(encrypted ? { backupPassword } : { plain: true }),
    });
    for (let i = 0; i < 100; i++) {
      if ((await backupTask(a, taskId)).phase === "ready") break;
      await sleep(100);
    }
    await s.stop();
    assert.equal(sql("pragma user_version"), "4");
    const versions = () =>
      sql(
        "select v.id,hex(i.digest) from variants v join integrity i on i.id=v.id where purpose in ('av1','h264') order by v.id",
      );
    const expected = versions();
    assert.equal(expected.split("\n").length, 2);
    await s.restart();
    assert.equal(sql("pragma user_version"), "17");
    await sleep(600);
    assert.equal(
      sql("select count(*) from cover_analysis where phase='scan'"),
      "3",
    );
    if (encrypted) {
      // 仅在本用例创建的临时对象卷内短暂移走视频版本，验证旧图和重试。
      const files = sql(
        "select id from variants where purpose='main' AND mime LIKE 'video/%'",
      )
        .split("\n")
        .map((id) =>
          existsSync(objectPath(s.data, id))
            ? objectPath(s.data, id)
            : join(s.data, "objects", id.replaceAll("-", "")),
        );
      for (const path of files) await rename(path, path + ".held");
      await a("sessions", login);
      for (let i = 0; i < 150; i++) {
        if ((await a("jobs")).covers.failed) break;
        await sleep(100);
      }
      assert.equal((await a("jobs")).covers.failed, 1);
      assert((await a("assets/" + video + "/variants/" + thumb)).length > 0);
      await a("vault/lock", {});
      for (const path of files) await rename(path + ".held", path);
      await sleep(600);
      assert.equal(
        sql("select count(*) from cover_analysis where phase='failed'"),
        "1",
      );
    }
    const hashes = new Map();
    for (const restore of [false, true]) {
      if (restore) {
        const proof = {
          password: login.password,
          ...(encrypted ? { backupPassword } : {}),
        };
        const plan = await a("admin/restores/preview", {
          source: taskId,
          server: true,
          ...proof,
        });
        assert.equal(plan.manifest.schema, 4);
        await a("admin/restores/" + plan.id + "/start", {
          ...proof,
          confirm: true,
          admin: login.username,
          adminPassword: login.password,
        });
        for (let i = 0; i < 200; i++) {
          await sleep(100);
          if (!(await a("status")).maintenance) break;
        }
        assert.equal((await a("status")).user, null);
        await s.restart();
      }
      const t = Date.now();
      await a("sessions", login);
      if (!restore && encrypted) await a("jobs/covers/retry", {});
      if (!restore) {
        // 旧海报还在时发起快照，并验证旧图仍能授权读取。
        const v = (await a("collections/" + cid)).items.find(
          (item) => item.id === video,
        ).thumbnail;
        assert.equal(v, thumb);
        const bytes = await a("assets/" + video + "/variants/" + v);
        assert(bytes.length > 0);
        const online = await a("admin/backups", {
          mode: "server",
          password: login.password,
          plain: true,
        });
        for (let i = 0; i < 100; i++) {
          if ((await backupTask(a, online.taskId)).phase === "ready") break;
          await sleep(100);
        }
        assert.equal((await backupTask(a, online.taskId)).phase, "ready");
      }
      {
        const v = await a("assets/" + video + "/playback");
        const hash = createHash("sha256")
          .update(await a("assets/" + video + "/variants/" + v.id))
          .digest("hex")
          .toUpperCase();
        assert(expected.includes(v.id + "|" + hash));
        hashes.set(v.id, hash);
      }
      assert.equal(hashes.size, 1);
      for (let i = 0; i < 150; i++) {
        if (!(await a("jobs")).covers.pending) break;
        await sleep(100);
      }
      assert.deepEqual((await a("jobs")).covers, { pending: 0, failed: 0 });
      const d = await a("collections/" + cid);
      assert.equal(d.cover, null);
      assert.notEqual(d.effectiveCover, first);
      assert.deepEqual(
        d.items.map((i) => i.id),
        order,
      );
      assert.deepEqual(d.tags, ["夜色"]);
      await guest("sessions", recipient);
      const shared = (await guest(path + "/items?grant=" + grant.id)).album;
      assert.equal(shared.cover, d.effectiveCover);
      assert.deepEqual(shared.coverFocus, d.coverFocus);
      assert.deepEqual(shared.tags, []);
      assert.equal((await guest("shared")).items[0].cover, d.effectiveCover);

      assert.equal((await a("collections/" + other)).cover, img);
      const now = d.items.find((x) => x.id === video).thumbnail;
      assert.notEqual(now, thumb);
      assert(
        (
          await guest(
            "assets/" + video + "/variants/" + now + "?grant=" + grant.id,
          )
        ).length > 0,
      );
      await a(path + "/shares/" + grant.id, undefined, "DELETE");
      await guest(
        "assets/" + video + "/variants/" + now + "?grant=" + grant.id,
        undefined,
        "GET",
        404,
      );

      const data = await a("assets/" + video + "/variants/" + now);
      const gray = exec(
        "ffmpeg",
        [
          "-v",
          "error",
          "-i",
          "pipe:0",
          "-pix_fmt",
          "gray",
          "-f",
          "rawvideo",
          "pipe:1",
        ],
        { input: data },
      );
      assert(gray.some((v) => v > 100));
      console.log("PASS v4", {
        encrypted,
        restore,
        ms: Date.now() - t,
        selectedImage: d.effectiveCover === img,
      });
    }
  } finally {
    await s.close();
  }
}
