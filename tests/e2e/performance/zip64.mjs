import { objectPath } from "../support/objects.mjs";
// Optional large fixture: use only a disposable library. Requires ~5 GiB free.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createWriteStream } from "node:fs";
import { appendFile, truncate } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import {
  loginBody,
  server,
  client,
  password,
  fixture,
  importFile,
} from "../support/api.mjs";

const s = await server(0);
try {
  const a = client(s.base),
    owner = { username: "large", password: password() };
  await a("setup", { locale: "en-US", ...owner, encrypted: false });
  await a("sessions", owner);
  const asset = await importFile(
    a,
    fixture(true),
    "large.mp4",
    "new:大文件",
    "video",
  );
  const cid = (await a("collections")).items[0].id;
  await importFile(a, fixture(), "end.png", "existing:" + cid);
  const version = await a("assets/" + asset + "/playback");
  const path = objectPath(s.data, version.id);
  // Extend a real MP4 with an ISO BMFF free-space box instead of transcoding 4 GiB.
  const free = Buffer.alloc(16);
  free.writeUInt32BE(1);
  free.write("free", 4);
  free.writeBigUInt64BE(2n ** 32n, 8);
  await appendFile(path, free);
  const size = version.size + 2 ** 32;
  await truncate(path, size);
  const sha = execFileSync("shasum", ["-a", "256", path], {
    encoding: "utf8",
  }).split(" ")[0];
  execFileSync("sqlite3", [
    join(s.data, "library.sqlite"),
    `UPDATE variants SET size=${size} WHERE id='${version.id}'; UPDATE integrity SET digest=X'${sha}' WHERE id='${version.id}'; DELETE FROM zip_crc WHERE version='${version.id}';`,
  ]);
  const route = "collections/" + cid + "/downloads";
  const selection = {
    all: false,
    items: [
      asset,
      (await a("collections/" + cid)).items.find((x) => x.id !== asset).id,
    ],
  };
  const { request, token } = await a(route + "/preview", selection);
  const confirmation = { request, token, selection };
  let result = await a(route, confirmation);
  let prepared = 0;
  while ("prepared" in result) {
    assert(result.prepared > prepared && result.prepared < size);
    prepared = result.prepared;
    result = await a(route, confirmation);
  }
  assert(prepared > 0, "large legacy checksums must span multiple requests");
  const { id } = result;
  assert.deepEqual(await a(route, confirmation), result);
  const login = await fetch(s.base + "/api/sessions", {
    method: "POST",
    headers: { "content-type": "application/json", "x-yochacha": "1" },
    body: JSON.stringify(await loginBody(s.base, owner)),
  });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const url = s.base + "/api/" + route + "/" + id;
  const head = await fetch(url, { method: "HEAD", headers: { cookie } });
  const etag = head.headers.get("etag"),
    length = Number(head.headers.get("content-length"));
  assert(length > size);
  const target = join(s.data, "large.zip");
  const first = await fetch(url, { headers: { cookie } });
  const hash = createHash("sha256");
  let offset = 0;
  await pipeline(
    first.body,
    async function* (chunks) {
      for await (const chunk of chunks) {
        hash.update(chunk);
        offset += chunk.length;
        yield chunk;
        if (offset > 3 * 2 ** 30) break;
      }
    },
    createWriteStream(target),
  );
  const rest = await fetch(url, {
    headers: { cookie, range: "bytes=" + offset + "-", "if-range": etag },
  });
  assert.equal(rest.status, 206);
  assert.equal(
    rest.headers.get("content-range"),
    `bytes ${offset}-${length - 1}/${length}`,
  );
  assert.equal(Number(rest.headers.get("content-length")), length - offset);
  await pipeline(
    rest.body,
    async function* (chunks) {
      for await (const chunk of chunks) {
        hash.update(chunk);
        yield chunk;
      }
    },
    createWriteStream(target, { flags: "a" }),
  );
  const whole = await fetch(url, { headers: { cookie } });
  const expected = createHash("sha256");
  for await (const chunk of whole.body) expected.update(chunk);
  assert.equal(hash.digest("hex"), expected.digest("hex"));
  execFileSync("python3", [
    "-c",
    `import hashlib,sys,zipfile
z=zipfile.ZipFile(sys.argv[1])
assert len(z.infolist())==2
h=hashlib.sha256()
with z.open(z.infolist()[0]) as f:
 for b in iter(lambda:f.read(1<<20),b''):h.update(b)
assert h.hexdigest()==sys.argv[2]
assert z.read(z.infolist()[1])[:4]==b'\\x89PNG'`,
    target,
    sha,
  ]);
  console.log("ZIP64 verified", { length, offset, resumed: length - offset });
} finally {
  await s.close();
}
