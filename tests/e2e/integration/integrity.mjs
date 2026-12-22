import { objectPath } from "../support/objects.mjs";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import {
  activeJobs,
  server,
  client,
  fixture,
  password,
  published,
  submitFile,
} from "../support/api.mjs";

async function until(fn) {
  for (let i = 0; i < 160; ++i) {
    const value = await fn();
    if (value) return value;
    await sleep(100);
  }
  throw Error("timeout");
}
for (const encrypted of [false, true]) {
  const s = await server(4486),
    r = client(s.base);
  const db = new DatabaseSync(join(s.data, "library.sqlite"), {
    readOnly: true,
  });
  const disk = (id) => objectPath(s.data, id);
  const version = (asset, purpose) =>
    db
      .prepare("SELECT id FROM variants WHERE asset=? AND purpose=?")
      .get(asset, purpose)?.id;
  try {
    const owner = { username: "owner", password: password() };
    await r("setup", { locale: "en-US", ...owner, encrypted });
    await r("sessions", owner);
    if (encrypted)
      await r("vault/verify-recovery", await r("vault/setup", owner));
    const batch = await r("imports", {
      request: password(),
      items: [{ kind: "image", name: "image.png", group: "new:album" }],
      processing: { image: { format: "webp" } },
    });
    const asset = batch.items[0],
      path = "assets/" + asset,
      upload = "imports/" + batch.id;
    // A change outside the PNG payload leaves a perfectly decodable image of the same size.
    const input = Buffer.concat([fixture(), Buffer.alloc(8)]);
    await r(upload + "/items/" + asset, input, "PUT");
    const source = version(asset, "source");
    if (!encrypted) {
      const changed = Buffer.from(input);
      changed[changed.length - 1] ^= 1;
      await writeFile(disk(source), changed);
    }
    await r(upload + "/commit", {});
    if (!encrypted) {
      const job = await until(async () => {
        const j = (await activeJobs(r)).find((x) => x.id === asset);
        return ["failed", "done"].includes(j.state) && j;
      });
      assert.equal(
        job.state,
        "failed",
        "a changed upload must not be transcoded or published",
      );
      assert.equal(job.original, input.length);
      assert.equal(job.mainSize, null);
      assert.equal(job.outcome, null);
      assert.equal(version(asset, "source"), source);
      assert.equal(version(asset, "candidate"), undefined);
      assert.equal(version(asset, "main"), undefined);
      await r(path + "/playback", undefined, "GET", 404);
      await writeFile(disk(source), input);
      await r("jobs/" + asset + "/retry", {});
    }
    await published(r, asset);
    const main = version(asset, "main"),
      old = version(asset, "thumb");
    const url = (id) => path + "/variants/" + id;
    const before = await r(url(main));
    const raw = await readFile(disk(old));
    raw[2] ^= 1;
    await writeFile(disk(old), raw);
    await r(url(old), undefined, "GET", 500);
    const next = await until(() => {
      const id = version(asset, "thumb");
      return id && id !== old && id;
    });
    await r(url(old), undefined, "GET", 404);
    assert.equal((await r(url(next))).subarray(8, 12).toString(), "WEBP");
    assert.equal(version(asset, "main"), main);
    assert((await r(url(main))).equals(before));
    await r("jobs/" + asset, undefined, "DELETE", 404);
    const album = (await r("collections")).items[0].id;
    const broken = await submitFile(
      r,
      fixture().subarray(0, 20),
      "invalid.png",
      "existing:" + album,
    );
    await until(async () =>
      (await activeJobs(r)).some(
        (x) => x.id === broken && x.state === "failed",
      ),
    );
    const brokenId = version(broken, "source");
    const collection = "collections/" + album;
    const detail = await r(collection);
    assert.deepEqual(
      detail.items.map((x) => x.id),
      [asset],
    );
    await r(
      collection + "?deleteExclusiveAtRevision=" + detail.revision,
      undefined,
      "DELETE",
      409,
    );
    await r("jobs/" + broken, undefined, "DELETE");
    await assert.rejects(readFile(disk(brokenId)), { code: "ENOENT" });
    assert.equal((await r("jobs?history=true")).total, 1);
    assert((await r(url(main))).equals(before));
    console.log("PASS upload checksum and same-length thumbnail damage", {
      encrypted,
    });
  } finally {
    db.close();
    await s.close();
  }
}
