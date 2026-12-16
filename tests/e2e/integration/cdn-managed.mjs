import assert from "node:assert/strict";
import { chromium } from "@playwright/test";
import { edge } from "../../../deploy/cdn/local.mjs";
import { createServer, get } from "node:http";
import { readFile, stat, unlink } from "node:fs/promises";
import {
  loginBody,
  client,
  server,
  password,
  fixture,
  importFile,
} from "../support/api.mjs";
const s = await server(4533);
try {
  const a = client(s.base),
    login = { username: "owner", password: password() };
  await a("setup", { locale: "en-US", ...login, encrypted: true });
  await a("sessions", login);
  await a("vault/verify-recovery", await a("vault/setup", login));
  const state = await a("admin/cdn");
  assert(state.available && state.managed && state.editable);
  assert.equal(state.managed_port, Number(new URL(s.base).port));
  const config = {
    ...state.config,
    edge: "https://cdn.example.com",
    origin: "https://origin.example.com",
  };
  const save = (
    revision,
    proof = null,
    status = 200,
    changes = {},
    headers = {},
  ) =>
    a(
      "admin/cdn",
      {
        config: { ...config, ...changes },
        revision,
        proof,
        password: login.password,
        rotate_origin: false,
        rotate_signing: false,
      },
      "POST",
      status,
      headers,
    );
  for (const edge of [
    config.origin,
    "http://unsafe.example.com",
    "https://a.example.org/path",
    "https://a.example.com;",
  ])
    await save(state.revision, null, 400, { edge });
  await save(state.revision, null, 400, {}, { origin: config.origin });
  const keys = await save(state.revision);
  assert(keys.origin_key && keys.signing_key);
  const key = s.data + "/distribution.key",
    file = s.data + "/distribution.sealed";
  assert.equal((await stat(key)).mode & 0o777, 0o600);
  assert(!(await readFile(file)).includes(keys.origin_key));
  const csp = (await fetch(s.base + "/media-worker.js")).headers.get(
    "content-security-policy",
  );
  assert(csp.includes(config.origin) && csp.includes(config.edge));
  const pull = (path, auth = keys.origin_key) =>
    new Promise((resolve, reject) => {
      get(
        s.base + path,
        { headers: { host: "origin.example.com", [config.header]: auth } },
        (res) => {
          const chunks = [];
          res.on("data", (v) => chunks.push(v));
          res.on("end", () =>
            resolve({
              status: res.statusCode,
              headers: res.headers,
              body: Buffer.concat(chunks),
            }),
          );
        },
      ).on("error", reject);
    });
  assert.equal((await pull("/api/status")).status, 404);
  config.enabled = true;
  await save(keys.revision, null, 409);
  const probe = await a("admin/cdn/probe", {}),
    path = new URL(probe.first).pathname;
  assert.equal(
    (
      await fetch(s.base + path, {
        headers: { [config.header]: keys.origin_key },
      })
    ).status,
    404,
  );
  assert.equal((await pull(path, "bad")).status, 403);
  const response = await pull(path);
  assert.equal(response.status, 200);
  const enabled = await save(keys.revision, [...response.body]);
  assert.equal(enabled.origin_key, null);
  assert.equal((await a("status")).cdnRevision, enabled.revision);
  await s.restart();
  await a("sessions", login);
  assert((await a("admin/cdn")).config.enabled);
  const image = fixture(),
    asset = await importFile(a, image, "test.png", "");
  const version = (await a("assets/" + asset + "/playback")).id;
  const tickets = await a("media/tickets", {
    account: (await a("status")).user.id,
    items: [{ asset, version, start: 0 }],
  });
  const media = await pull(new URL(tickets.items[0].ticket.urls[0]).pathname);
  assert.equal(media.body.length, image.length + 40);
  assert(!media.body.includes(image.subarray(0, 16)));
  assert.match(media.headers["cache-control"], /s-maxage=/);
  // 在回环地址模拟独立域名和反代，验证浏览器切换至新配置的 Worker。
  process.env.YOCHACHA_CDN_LOCAL = "1";
  await s.restart();
  await a("sessions", login);
  config.enabled = false;
  const reverse = createServer((req, res) => {
    get(s.base + req.url, { headers: req.headers }, (up) => {
      res.writeHead(up.statusCode, {
        ...up.headers,
        "access-control-allow-origin": s.base,
      });
      up.pipe(res);
    }).on("error", () => res.destroy());
  });
  const listen = async (server) => {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    return "http://127.0.0.1:" + server.address().port;
  };
  const env = { GALLERY: s.base, ORIGIN: await listen(reverse) };
  const proxy = edge(env);
  let browser;
  try {
    config.edge = await listen(proxy.server);
    config.origin = env.ORIGIN;
    const fresh = await save(enabled.revision);
    env.ORIGIN_KEY = fresh.origin_key;
    env.SIGNING_KEY = fresh.signing_key;
    browser = await chromium.launch({ channel: "chrome" });
    const page = await browser.newPage({ locale: "zh-CN" });
    const r = await page.request.post(s.base + "/api/sessions", {
      headers: { "x-yochacha": "1" },
      data: await loginBody(s.base, login),
    });
    assert(r.ok());
    await page.goto(s.base + "/settings");
    await page.locator(".settings-tabs button").last().click();
    const click = (name) =>
      page.getByRole("button", { name, exact: true }).click({ timeout: 15000 });
    await page.getByLabel("管理员密码", { exact: true }).fill(login.password);
    await click("测试连接");
    await click("启用 CDN");
    await page.getByRole("button", { name: "停用 CDN", exact: true }).waitFor();
    const active = await a("admin/cdn");
    assert(active.config.enabled);
    await page.waitForFunction(
      (rev) =>
        navigator.serviceWorker.controller?.scriptURL.endsWith(
          "?protocol=2&v=" + rev,
        ),
      active.revision,
    );
    console.log("Managed browser probe + activation OK");
  } finally {
    await browser?.close();
    proxy.server.close();
    reverse.close();
  }
  const sealed = await readFile(file);
  await unlink(key);
  await s.restart();
  await a("sessions", login);
  const broken = await a("admin/cdn");
  assert(broken.invalid && !broken.available);
  assert.deepEqual(await readFile(file), sealed);
  console.log("Managed origin OK");
} finally {
  await s.close();
}
