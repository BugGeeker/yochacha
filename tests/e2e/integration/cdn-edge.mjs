// 随机端口和一次性凭据。仅测试本地合成密文。
import { createServer } from "node:http";
import { once } from "node:events";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import { edge } from "../../../deploy/cdn/local.mjs";
async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return "http://127.0.0.1:" + server.address().port;
}
let pulls = 0;
const data = randomBytes(1048616),
  key = randomBytes(32).toString("hex");
const origin = createServer(async (req, res) => {
  pulls++;
  assert.equal(req.headers["yochacha-origin-auth"], key);
  assert(
    !req.headers.cookie && !req.headers.authorization && !req.headers.referer,
  );
  await sleep(60);
  res.writeHead(200, {
    "content-type": "application/octet-stream",
    "content-length": data.length,
    "cache-control": "public, max-age=0, s-maxage=60, no-transform",
  });
  res.end(data);
});
const env = {
  GALLERY: "https://gallery.example.com",
  ORIGIN: await listen(origin),
  ORIGIN_KEY: key,
  SIGNING_KEY: randomBytes(16).toString("hex"),
};
const proxy = edge(env);
const base = await listen(proxy.server),
  path = "/media/v1/" + randomUUID() + "/1/" + randomUUID() + "/0.bin";
function url(secret = env.SIGNING_KEY) {
  const e = Math.floor(Date.now() / 1000) + 90,
    n = randomBytes(16).toString("hex");
  return (
    base +
    path +
    "?e=" +
    e +
    "&n=" +
    n +
    "&s=" +
    createHmac("sha256", secret).update([path, e, n].join("\n")).digest("hex")
  );
}
try {
  await Promise.all(
    Array.from({ length: 6 }, async () => {
      const r = await fetch(url(), {
        headers: { cookie: "synthetic=1", authorization: "synthetic" },
      });
      assert.equal(r.status, 200);
      assert.equal(r.headers.get("cache-control"), "no-store, no-transform");
      assert.deepEqual(Buffer.from(await r.arrayBuffer()), data);
    }),
  );
  assert.equal(pulls, 1);
  const old = url();
  env.PREVIOUS_SIGNING_KEY = env.SIGNING_KEY;
  env.SIGNING_KEY = randomBytes(16).toString("hex");
  assert.equal((await fetch(old, { method: "HEAD" })).status, 200);
  delete env.PREVIOUS_SIGNING_KEY;
  assert.equal((await fetch(old)).status, 403);
  assert.equal(
    (await fetch(url(), { headers: { range: "bytes=0-1" } })).status,
    403,
  );
  origin.close();
  origin.closeAllConnections();
  const hot = await fetch(url());
  assert.equal(hot.headers.get("x-cache"), "HIT");
  assert.deepEqual(Buffer.from(await hot.arrayBuffer()), data);
  proxy.clear();
  assert.equal((await fetch(url())).status, 502);
  assert.equal(proxy.entries.size, 0);
  env.ORIGIN = "http://origin.example.com";
  assert.equal((await fetch(url())).status, 503);
  console.log(
    "PASS edge 6 cold signed requests, 1 origin read, rotation, hot offline, no negative caching",
  );
} finally {
  origin.close();
  proxy.server.close();
  proxy.server.closeAllConnections();
}
