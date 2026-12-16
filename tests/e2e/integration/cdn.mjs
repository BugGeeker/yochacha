import { pdf } from "../support/pdf.mjs";
import { objectPath } from "../support/objects.mjs";
import { seedGallery, measureGallery } from "../performance/cdn-reader.mjs";
import {
  loginBody,
  client,
  server,
  fixture,
  importFile,
  published,
  password,
} from "../support/api.mjs";
import { edge } from "../../../deploy/cdn/local.mjs";
import { chromium, firefox, webkit } from "@playwright/test";
import {
  mkdtemp,
  rm,
  readFile,
  rename,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { spawn, execFileSync } from "node:child_process";
import {
  randomBytes,
  createHash,
  generateKeyPairSync,
  verify,
} from "node:crypto";
import assert from "node:assert/strict";
import { once } from "node:events";
const port =
  process.env.YO_BROWSER === "firefox"
    ? 4593
    : process.env.YO_BROWSER === "webkit"
      ? 4596
      : process.env.YO_LONG
        ? 4599
        : 4590;
const temp = await mkdtemp("/tmp/yo-cdn-"),
  origin = "http://127.0.0.1:" + (port + 1),
  cdn = "http://127.0.0.1:" + (port + 2);
const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
await writeFile(
  temp + "/cloudfront.key",
  rsa.privateKey.export({ type: "pkcs8", format: "der" }),
  { mode: 0o600 },
);
process.env.YOCHACHA_CLOUDFRONT_KEY_FILE = temp + "/cloudfront.key";
process.env.YOCHACHA_CLOUDFRONT_ID = "TESTKEYID";
delete process.env.YOCHACHA_CDN_KEY_FILE;
Object.assign(process.env, {
  YOCHACHA_CDN_SOCKET: temp + "/publish",
  YOCHACHA_CDN_LOCAL: "1",
  YOCHACHA_CDN_SITES: cdn + "," + origin,
  YOCHACHA_CDN_KEY: randomBytes(32).toString("base64url"),
});
const service = await server(port);
const { base, data } = service;
const a = client(base),
  b = client(base),
  owner = { username: "owner", password: password() },
  member = { username: "reader", password: password() };
const child = spawn("target/debug/yo-origin", [], {
  env: {
    YOCHACHA_CDN_SOCKET: temp + "/publish",
    YOCHACHA_MEDIA: data + "/objects",
    YOCHACHA_CDN_BIND: "127.0.0.1:" + (port + 1),
  },
  stdio: "inherit",
});
let proxy, browser;
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
try {
  await a("setup", { locale: "en-US", ...owner, encrypted: false });
  await a("sessions", owner);
  const plainConfig = (await a("admin/cdn")).config;
  await a(
    "admin/cdn",
    {
      revision: "",
      config: { ...plainConfig, origin, edge: cdn },
      password: owner.password,
      rotate_signing: false,
      rotate_origin: false,
    },
    "POST",
    400,
  );
  await a("admin/settings", { hours: 24, encrypted: true }, "PATCH");
  async function init(req, login) {
    await req("sessions", login);
    const { recovery } = await req("vault/setup", login);
    await req("vault/verify-recovery", { recovery });
    return (await req("status")).user.id;
  }
  const account = await init(a, owner);
  await a("admin/users", member);
  await b("sessions", member);
  member.password = password();
  await b("me/password", { password: member.password });
  const other = await init(b, member);
  await b("admin/cdn", undefined, "GET", 403);
  const config = {
    ...(await a("admin/cdn")).config,
    edge: cdn,
    origin,
    blocks: 1,
    ttl: 60,
    prefetch: process.env.YO_LONG ? 1 : 2,
    timeout: 5,
  };
  let revision = (await a("admin/cdn")).revision;
  const save = async (extra = {}, code = 200) => {
    const response = await a(
      "admin/cdn",
      {
        revision,
        config,
        password: owner.password,
        rotate_signing: false,
        rotate_origin: false,
        ...extra,
      },
      "POST",
      code,
    );
    if (code === 200) revision = response.revision;
    return response;
  };
  await save({ config: { ...config, edge: "http://localhost:80" } }, 400);
  for (const provider of ["aliyun", "tencent", "cloudfront"]) {
    const settings = await save({ config: { ...config, provider } });
    const u = new URL((await a("admin/cdn/probe", {})).first);
    if (provider === "cloudfront") {
      const decode = (key) =>
        Buffer.from(
          u.searchParams
            .get(key)
            .replaceAll("-", "+")
            .replaceAll("~", "/")
            .replaceAll("_", "="),
          "base64",
        );
      assert(!settings.signing_key);
      assert.equal(u.searchParams.get("Key-Pair-Id"), "TESTKEYID");
      const policy = decode("Policy");
      assert.equal(JSON.parse(policy).Statement[0].Resource, cdn + u.pathname);
      assert(verify("sha256", policy, rsa.publicKey, decode("Signature")));
    } else {
      const [time, nonce, uid, md5] = u.searchParams
        .get(provider === "aliyun" ? "auth_key" : "sign")
        .split("-");
      assert.equal(
        createHash("md5")
          .update(
            [u.pathname, time, nonce, uid, settings.signing_key].join("-"),
          )
          .digest("hex"),
        md5,
      );
    }
  }
  const keys = await save();
  assert(
    keys.origin_key && keys.signing_key && keys.origin_key !== keys.signing_key,
  );
  assert(!(await a("admin/cdn")).origin_key);
  const env = {
    GALLERY: base,
    ORIGIN: origin,
    ORIGIN_KEY: keys.origin_key,
    SIGNING_KEY: keys.signing_key,
  };
  proxy = edge(env);
  const [serveEdge] = proxy.server.listeners("request");
  proxy.server.removeListener("request", serveEdge);
  let delayPath = "",
    timeoutOnce = "",
    rejectOnce = "",
    delayed = 0;
  const expiries = new Set();
  proxy.server.on("request", (req, res) => {
    const u = new URL(req.url, cdn);
    if (u.pathname === timeoutOnce) {
      timeoutOnce = "";
      return setTimeout(() => {
        if (!res.destroyed) res.destroy();
      }, 7000);
    }
    if (u.pathname === rejectOnce) {
      rejectOnce = "";
      res.writeHead(403, {
        "Access-Control-Allow-Origin": base,
        "Cache-Control": "no-store",
      });
      return res.end();
    }
    if (delayPath && u.pathname.includes(delayPath)) {
      expiries.add(Number(u.searchParams.get("e")));
      delayed++;
      return setTimeout(() => serveEdge(req, res), 1900);
    }
    return serveEdge(req, res);
  });
  let leaked = false,
    requests = 0;
  proxy.server.on("request", (req) => {
    requests++;
    if (
      req.headers.cookie ||
      req.headers.authorization ||
      req.headers.referer ||
      req.headers[config.header.toLowerCase()] ||
      req.method !== "GET"
    )
      leaked = true;
  });
  proxy.server.listen(port + 2, "127.0.0.1");
  await once(proxy.server, "listening");
  const p = await a("admin/cdn/probe", {});
  for (const path of [
    "/",
    "/api/status",
    "/api/admin/cdn",
    "/api/media/tickets",
    "/api/sessions",
  ])
    assert.equal((await fetch(origin + path)).status, 404);
  const path = new URL(p.first).pathname;
  const raw = (path, key) =>
    fetch(origin + path, { headers: key ? { [config.header]: key } : {} });
  assert.equal((await raw(path)).status, 403);
  assert.equal((await raw(path, "bad")).status, 403);
  assert.equal((await raw(path, keys.origin_key)).status, 200);
  assert.equal((await fetch(p.first)).headers.get("x-cache"), "MISS");
  assert.equal((await fetch(p.second)).headers.get("x-cache"), "HIT");
  for (const url of [p.expired, p.second + "0", cdn + path])
    assert.equal((await fetch(url)).status, 403);
  const cached = proxy.entries.get("http://edge.local" + path);
  cached.headers.set("set-cookie", "invalid");
  const refused = await fetch(p.first);
  assert.equal(refused.status, 422);
  assert(!refused.headers.has("set-cookie"));
  cached.headers.delete("set-cookie");
  assert.equal((await fetch(p.first)).status, 200);
  const image = fixture(),
    movie = Buffer.concat([fixture(true), randomBytes(4 * 1048576)]);
  const asset = await importFile(a, movie, "clip.mp4", "new:CDN", "video");
  const photo = await importFile(a, image, "image.png", "");
  const version = (await a("assets/" + asset + "/playback")).id;
  const photoVersion = (await a("assets/" + photo + "/playback")).id;
  config.enabled = true;
  const proof = Array.from(
    new Uint8Array(await (await fetch(p.first)).arrayBuffer()),
  );
  assert.equal(sha(Buffer.from(proof)), Buffer.from(p.digest).toString("hex"));
  await save({}, 409);
  await save({ revision: "stale", proof }, 409);
  await save({ proof });
  const item = { asset, version, start: 0 };
  const get = async (req, account, items) =>
    (await req("media/tickets", { account, items })).items;
  const pdfBytes = pdf(2);
  const book = await importFile(a, pdfBytes, "Book.pdf", "", "pdf");
  const bookVersion = (await a("assets/" + book + "/playback")).id;
  const source = { asset: book, version: bookVersion, start: 0 };
  const [pdfAccess] = await get(a, account, [source]);
  assert(pdfAccess.direct && !pdfAccess.ticket);
  const [unshared] = await get(b, other, [source]);
  assert(!unshared.direct && !unshared.ticket);
  assert.deepEqual(
    await a(
      "assets/" + book + "/variants/" + bookVersion,
      undefined,
      "GET",
      206,
      { range: "bytes=11-255" },
    ),
    pdfBytes.subarray(11, 256),
  );
  const [t] = await get(a, account, [item]);
  const sealed = await readFile(data + "/distribution.sealed");
  assert(
    !sealed.includes(keys.origin_key) && !sealed.includes(keys.signing_key),
  );
  assert(t.ticket);
  const [url] = t.ticket.urls;
  const disk = await readFile(objectPath(data, version));
  const measured = async (url) => {
    const start = performance.now();
    const r = await fetch(url);
    const bytes = Buffer.from(await r.arrayBuffer());
    console.log(
      r.headers.get("x-cache"),
      bytes.length,
      Math.round(performance.now() - start),
      "ms",
    );
    return bytes;
  };
  const first = await measured(url);
  assert.deepEqual(first, disk.subarray(0, 1048616));
  const originPath = new URL(url).pathname;
  // Read through the independent origin, bypassing the populated edge cache.
  const sharded = objectPath(data, version);
  const legacy = data + "/objects/" + version.replaceAll("-", "");
  await rename(sharded, legacy);
  const oldResponse = await raw(originPath, keys.origin_key);
  assert.equal(oldResponse.status, 200);
  assert.deepEqual(Buffer.from(await oldResponse.arrayBuffer()), first);
  await symlink(legacy, sharded);
  assert.equal((await raw(originPath, keys.origin_key)).status, 404);
  await unlink(sharded);
  await rename(legacy, sharded);
  const head = await fetch(origin + originPath, {
    method: "HEAD",
    headers: { [config.header]: keys.origin_key },
  });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("content-length"), "1048616");
  assert.equal(
    (await raw(originPath.replace("0.bin", "999999999.bin"), keys.origin_key))
      .status,
    404,
  );
  assert.equal(
    (await raw(originPath.replace(version, account), keys.origin_key)).status,
    403,
  );
  const album = (await a("collections")).items.find((c) => c.title === "CDN");
  const share = await a("collections/" + album.id + "/shares", {
    username: member.username,
  });
  const shared = { ...item, grant: share.id };
  const [no, yes] = await get(b, other, [item, shared]);
  assert(!no.ticket && !no.direct);
  assert(yes.ticket);
  assert.notEqual(yes.ticket.urls[0], url);
  assert.deepEqual(await measured(yes.ticket.urls[0]), first);
  assert.equal((await fetch(yes.ticket.urls[0])).headers.get("x-cache"), "HIT");
  await a(
    "collections/" + album.id + "/shares/" + share.id,
    undefined,
    "DELETE",
  );
  assert(!(await get(b, other, [shared]))[0].ticket);
  await a(
    "media/tickets",
    { account, items: Array(17).fill(item) },
    "POST",
    400,
  );
  const staged = await a("imports", {
    processing: {},
    request: crypto.randomUUID(),
    items: [{ name: "pending.png", group: "", kind: "image" }],
  });
  const stagedAsset = staged.items[0];
  await a("imports/" + staged.id + "/items/" + stagedAsset, image, "PUT");
  const db = new DatabaseSync(data + "/library.sqlite", { readOnly: true });
  const stagedVersion = db
    .prepare("SELECT id FROM variants WHERE asset=?")
    .get(stagedAsset).id;
  db.close();
  const stagedPath = originPath.replace(version, stagedVersion);
  assert.equal((await raw(stagedPath, keys.origin_key)).status, 403);
  assert(
    !(
      await get(a, account, [
        { asset: stagedAsset, version: stagedVersion, start: 0 },
      ])
    )[0].ticket,
  );
  await a("imports/" + staged.id + "/commit", {});
  await published(a, stagedAsset);
  assert.equal((await raw(stagedPath, keys.origin_key)).status, 200);
  const paths = process.env.YO_PERF ? await seedGallery(a, image) : [];
  const savedKey = process.env.YOCHACHA_CDN_KEY;
  process.env.YOCHACHA_CDN_KEY = randomBytes(32).toString("base64url");
  await service.restart();
  await a("sessions", owner);
  assert((await a("admin/cdn")).invalid);
  assert.equal((await a("status")).cdn, false);
  await a("media/tickets", { account, items: [item] }, "POST", 403);
  assert.equal((await raw(originPath, keys.origin_key)).status, 403);
  assert((await readFile(data + "/distribution.sealed")).equals(sealed));
  process.env.YOCHACHA_CDN_KEY = savedKey;
  console.log("PASS staged publication + wrong deployment key");
  await service.restart();
  await a("sessions", owner);
  assert((await a("admin/cdn")).config.enabled);
  browser = await (process.env.YO_BROWSER === "firefox"
    ? firefox.launch()
    : process.env.YO_BROWSER === "webkit"
      ? webkit.launchPersistentContext(temp + "/browser")
      : chromium.launch({ channel: "chrome" }));
  const ctx =
    process.env.YO_BROWSER === "webkit"
      ? browser
      : await browser.newContext({ locale: "zh-CN" });
  const page = await ctx.newPage();
  page.setDefaultTimeout(12000);
  page.on("pageerror", (e) => console.log(e.name));
  const login = await page.request.post(base + "/api/sessions", {
    data: await loginBody(base, owner),
    headers: { "x-yochacha": "1" },
  });
  assert(login.ok());
  const ticketReply = await page.request.post(base + "/api/media/tickets", {
    data: { account, items: [item] },
    headers: { "x-yochacha": "1" },
  });
  assert.equal(ticketReply.headers()["cache-control"], "no-store");
  await page.goto(base);
  await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, {
    timeout: 15000,
  });
  const probe = await page.evaluate(
    async () =>
      new Promise((resolve) => {
        const channel = new MessageChannel();
        setTimeout(() => resolve(["timeout"]), 12000);
        channel.port1.onmessage = (e) => resolve(e.data.results);
        navigator.serviceWorker.controller.postMessage("probe", [
          channel.port2,
        ]);
      }),
  );
  console.log(probe);
  assert(probe.slice(0, 5).every((s) => s.status === "pass"));
  assert.equal(probe.length, 11);
  const virtual =
    "/_media/" + account + "/api/assets/" + asset + "/variants/" + version;
  const check = (url, range, method = "GET") =>
    page.evaluate(
      async ({ url, range, method }) => {
        const before = performance.now();
        const r = await fetch(url, {
          method,
          headers: range ? { Range: range } : {},
        });
        const bytes = await r.arrayBuffer();
        return {
          status: r.status,
          range: r.headers.get("content-range"),
          length: bytes.byteLength,
          ms: Math.round(performance.now() - before),
          hash: Array.from(
            new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
            (x) => x.toString(16).padStart(2, "0"),
          ).join(""),
        };
      },
      { url, range, method },
    );
  for (const [s, e] of [
    [0, 1],
    [1048574, 1048581],
    [0, movie.length - 1],
  ]) {
    const r = await check(virtual, "bytes=" + s + "-" + e);
    console.log("Range", r.status, r.length, r.ms, "ms");
    assert.equal(r.status, 206);
    assert.equal(r.range, "bytes " + s + "-" + e + "/" + movie.length);
    assert.equal(r.hash, sha(movie.subarray(s, e + 1)));
  }
  assert.equal(
    (await check(virtual, "bytes=-17")).hash,
    sha(movie.subarray(-17)),
  );
  assert.equal(
    (await check(virtual, "bytes=1048575-")).hash,
    sha(movie.subarray(1048575)),
  );
  assert.equal((await check(virtual, "bytes=999999999-")).status, 416);
  assert.equal((await check(virtual, "bytes=0-1,4-5")).status, 416);
  assert.equal(
    (await check(virtual.replace(account, other), "bytes=0-10")).status,
    403,
  );
  assert.equal((await check(virtual, null, "HEAD")).length, 0);
  rejectOnce = originPath;
  assert.equal(
    (await check(virtual, "bytes=0-7")).hash,
    sha(movie.subarray(0, 8)),
  );
  assert.equal(rejectOnce, "");
  const picture =
    "/_media/" + account + "/api/assets/" + photo + "/variants/" + photoVersion;
  proxy.clear();
  const pd = await check(picture.slice(picture.indexOf("/api/"))),
    pc = await check(picture),
    ph = await check(picture);
  for (const r of [pd, pc, ph]) assert.equal(r.hash, sha(image));
  console.log("photo direct/cold/hit ms", pd.ms, pc.ms, ph.ms);
  await check(virtual, "bytes=0-1048580");
  assert.equal(
    await page.evaluate(async (url) => {
      const i = new Image();
      i.src = url;
      await i.decode();
      return i.naturalWidth;
    }, picture),
    604,
  );
  console.log(
    "video",
    await page.evaluate(async (url) => {
      const v = document.createElement("video");
      v.muted = true;
      v.src = url;
      await v.play();
      v.currentTime = 1;
      await new Promise((resolve) => (v.onseeked = resolve));
      v.pause();
      return [v.videoWidth, v.currentTime];
    }, virtual),
  );
  assert.deepEqual(
    await page.evaluate(async () => [
      await caches.keys(),
      await indexedDB.databases(),
    ]),
    [[], []],
  );
  assert(
    await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      for await (const _ of root.keys()) return false;
      return !localStorage.length && !sessionStorage.length;
    }),
  );
  assert(!leaked);
  console.log("edge requests", requests, "cached objects", proxy.entries.size);
  const direct = virtual.slice(virtual.indexOf("/api/"));
  const baseline = await check(direct);
  assert.equal(baseline.hash, sha(movie));
  console.log("direct ms", baseline.ms);
  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: 5000 }),
    page.evaluate((url) => {
      const channel = new MessageChannel();
      channel.port1.onmessage = (e) => {
        const frame = document.createElement("iframe");
        frame.src = e.data;
        document.body.append(frame);
      };
      navigator.serviceWorker.controller.postMessage(
        { download: url, name: "sample.mp4" },
        [channel.port2],
      );
    }, virtual),
  ]);
  assert.equal(sha(await readFile(await download.path())), sha(movie));
  if (!process.env.YO_BROWSER) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("ServiceWorker.enable");
    await cdp.send("ServiceWorker.stopAllWorkers");
    assert.equal((await check(picture)).hash, sha(image));
    await page.reload();
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    assert.equal(
      (await check(virtual, "bytes=5-15")).hash,
      sha(movie.subarray(5, 16)),
    );
    await cdp.detach();
    console.log("PASS worker restart + reload");
    if (process.env.YO_LONG) {
      timeoutOnce = originPath;
      const recovered = await check(virtual, "bytes=0-7");
      assert.equal(recovered.hash, sha(movie.subarray(0, 8)));
      assert(recovered.ms >= 4900 && !timeoutOnce);
      console.log("PASS timeout and retry", recovered.ms);
      const large = Buffer.concat([fixture(true), randomBytes(34 * 1048576)]);
      const largeId = await importFile(a, large, "large.mp4", "", "video");
      const v = (await a("assets/" + largeId + "/playback")).id;
      const uri =
        "/_media/" + account + "/api/assets/" + largeId + "/variants/" + v;
      assert.equal((await check(uri)).hash, sha(large));
      delayPath = "/" + v + "/";
      const r = await check(uri).catch(async (e) => {
        console.log(
          "stream failed after",
          delayed,
          "requests, expiry windows",
          expiries.size,
          "original still available",
          (await a("assets/" + largeId + "/playback")).id === v,
        );
        throw e;
      });
      delayPath = "";
      assert.equal(r.hash, sha(large));
      assert(r.ms > 60000 && delayed === 35 && expiries.size >= 2);
      console.log(
        "PASS 35 segments, expiry windows",
        expiries.size,
        "ms",
        r.ms,
      );
    }
  }
  const entry = proxy.entries.get("http://edge.local" + new URL(url).pathname);
  entry.data[0] ^= 1;
  await assert.rejects(check(virtual, "bytes=0-12"));
  entry.data[0] ^= 1;
  const original = entry.data;
  entry.data = proxy.entries.get(
    "http://edge.local" + new URL(t.ticket.urls[1]).pathname,
  ).data;
  await assert.rejects(check(virtual, "bytes=0-12"));
  entry.data = original.slice(0, -1);
  await assert.rejects(check(virtual, "bytes=0-12"));
  entry.data = original;
  for (const blocks of [2, 4, 8, 16, 1]) {
    proxy.clear();
    config.blocks = blocks;
    await save();
    const cold = await check(virtual),
      warm = await check(virtual);
    assert.equal(cold.hash, sha(movie));
    assert.equal(warm.hash, cold.hash);
    console.log("MiB", blocks, "first/hit ms", cold.ms, warm.ms);
  }
  proxy.clear();
  env.ORIGIN_KEY = "wrong";
  await assert.rejects(check(virtual, "bytes=0-12"));
  config.fallback = true;
  await save();
  assert.equal(
    (await check(virtual, "bytes=0-12")).hash,
    sha(movie.subarray(0, 13)),
  );
  env.ORIGIN_KEY = keys.origin_key;
  assert.equal(
    (await check(virtual, "bytes=0-12")).hash,
    sha(movie.subarray(0, 13)),
  );
  const altered = proxy.entries.get("http://edge.local" + originPath);
  altered.data[1] ^= 1;
  await assert.rejects(check(virtual, "bytes=0-12"));
  altered.data[1] ^= 1;
  const intact = altered.data;
  altered.data = intact.slice(0, -1);
  await assert.rejects(check(virtual, "bytes=0-12"));
  altered.data = intact;
  const rotated = await save({ rotate_origin: true });
  for (const key of [keys.origin_key, rotated.origin_key])
    assert.equal((await raw(originPath, key)).status, 200);
  config.enabled = false;
  await save();
  assert.equal(
    (await check(virtual, "bytes=0-12")).hash,
    sha(movie.subarray(0, 13)),
  );
  config.enabled = true;
  if (process.env.YO_BROWSER) {
    const fresh = await a("admin/cdn/probe", {});
    await save({
      proof: [
        ...new Uint8Array(await (await fetch(fresh.first)).arrayBuffer()),
      ],
    });
  } else {
    await page.getByRole("button", { name: "设置", exact: true }).click();
    await page.getByRole("button", { name: "CDN 加速", exact: true }).click();
    const enable = page.getByRole("button", { name: "启用 CDN", exact: true });
    await page.getByLabel("管理员密码", { exact: true }).fill(owner.password);
    assert(await enable.isDisabled());
    await page.getByRole("button", { name: "测试连接", exact: true }).click();
    await enable.click();
    await page.getByRole("button", { name: "停用 CDN", exact: true }).waitFor();
    await page.getByRole("button", { name: "返回图库", exact: true }).click();
    assert((await a("admin/cdn")).config.enabled);
    console.log("PASS admin browser probe + activation");
  }
  for (const key of [rotated.origin_key, keys.origin_key])
    assert.equal((await raw(new URL(url).pathname, key)).status, 200);
  env.ORIGIN_KEY = rotated.origin_key;
  if (!process.env.YO_BROWSER) {
    const click = (name) =>
      page.getByRole("button", { name, exact: true }).click();
    const exact = Buffer.concat([image, randomBytes(1048576 - image.length)]);
    const exactId = await importFile(a, exact, "exact.png", "");
    const exactVersion = (await a("assets/" + exactId + "/playback")).id;
    const exactUrl =
      "/_media/" +
      account +
      "/api/assets/" +
      exactId +
      "/variants/" +
      exactVersion;
    assert.equal((await check(exactUrl)).hash, sha(exact));
    await click("设置");
    await click("CDN 加速");
    await click("测试连接");
    await page.getByText("通过 · 第二个签名命中缓存").waitFor();
    await click("返回图库");
    for (const ext of ["gif", "webp", "avif"]) {
      const path = temp + "/sample." + ext;
      if (ext !== "webp")
        execFileSync("ffmpeg", [
          "-v",
          "error",
          "-f",
          "lavfi",
          "-i",
          "testsrc2=s=128x96:r=4",
          "-frames:v",
          ext === "gif" ? "4" : "1",
          ...(ext === "avif" ? ["-c:v", "libsvtav1", "-preset", "10"] : []),
          path,
        ]);
      const src =
        ext === "webp"
          ? Buffer.from(
              await page.evaluate(() => {
                const c = document.createElement("canvas");
                c.width = 128;
                c.height = 96;
                c.getContext("2d").fillRect(0, 0, 64, 96);
                return c.toDataURL("image/webp").split(",")[1];
              }),
              "base64",
            )
          : await readFile(path);
      const asset = await importFile(a, src, "sample." + ext, "");
      const v = (await a("assets/" + asset + "/playback")).id;
      const uri =
        "/_media/" + account + "/api/assets/" + asset + "/variants/" + v;
      assert.equal((await check(uri)).hash, sha(src));
      assert.equal(
        await page.evaluate(async (url) => {
          const img = new Image();
          img.src = url;
          await img.decode();
          return img.naturalWidth;
        }, uri),
        128,
      );
    }
    console.log("PASS GIF, WebP, AVIF browser decode");
    const clip = await importFile(
      a,
      fixture(true),
      "fresh.mp4",
      "new:derived",
      "video",
      { video: { format: "h264" } },
    );
    const id = (await a("assets/" + clip + "/playback")).id;
    const mainPath = new URL(
      (await get(a, account, [{ asset: clip, version: id, start: 0 }]))[0]
        .ticket.urls[0],
    ).pathname;
    for (let n = 0; n < 120; n++) {
      if (
        (await a("jobs?history=true&limit=500")).items.find(
          (j) => j.title === "fresh.mp4",
        )?.state === "done"
      )
        break;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    const track = await a("assets/" + clip + "/playback");
    assert.equal((await raw(mainPath, env.ORIGIN_KEY)).status, 200);
    {
      const uri =
        "/_media/" + account + "/api/assets/" + clip + "/variants/" + track.id;
      const times = await page.evaluate(async (url) => {
        const v = document.createElement("video");
        v.muted = true;
        document.body.append(v);
        const start = performance.now();
        v.src = url;
        await v.play();
        const playing = performance.now();
        v.currentTime = 1;
        await new Promise((resolve) => (v.onseeked = resolve));
        const seek = performance.now();
        v.pause();
        await v.play();
        for (const time of [0.1, 1.3, 0.5]) {
          v.currentTime = time;
          await new Promise((resolve) => (v.onseeked = resolve));
        }
        v.pause();
        v.remove();
        return [Math.round(playing - start), Math.round(seek - playing)];
      }, uri);
      console.log(track.mime, "play/seek ms", ...times);
      assert.equal(
        (await check(uri)).hash,
        (await check(uri.slice(uri.indexOf("/api/")))).hash,
      );
    }
    assert(!leaked);
  }
  if (paths.length)
    await measureGallery({
      page,
      base,
      paths,
      account,
      proxy,
      originPid: child.pid,
      mainPid: service.pid,
    });
  const tab = await page.context().newPage();
  await tab.goto(base);
  const switchTo = async (data) => {
    const r = await tab.request.post(base + "/api/sessions", {
      data: await loginBody(base, data),
      headers: { "x-yochacha": "1" },
    });
    assert(r.ok());
  };
  await switchTo(member);
  assert.equal((await check(picture)).status, 403);
  await switchTo(owner);
  await page.reload();
  await page.getByRole("button", { name: "设置", exact: true }).waitFor();
  assert.equal((await check(picture)).hash, sha(image));
  await tab.close();
  console.log("PASS account switch across tabs");
  await a("vault/lock", {});
  assert.equal((await check(virtual)).status, 403);
  console.log("CDN integration OK");
} finally {
  await browser?.close();
  proxy?.server.close();
  child.kill();
  await service.close();
  await rm(temp, { recursive: true, force: true });
}
