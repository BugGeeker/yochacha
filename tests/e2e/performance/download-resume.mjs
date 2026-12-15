// Simulate a dropped connection without intercepting the browser's Range
// requests. Only disposable local fixtures and a loopback proxy are used.
import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { readFile } from "node:fs/promises";
import { chromium } from "@playwright/test";
import {
  client,
  server,
  password,
  fixture,
  importFile,
} from "../support/api.mjs";

const s = await server(0);
let browser, proxy;
try {
  const a = client(s.base),
    owner = { username: "resume", password: password() };
  await a("setup", { locale: "en-US", ...owner, encrypted: false });
  await a("sessions", owner);
  const payload = fixture(true);
  const extra = Buffer.alloc(8 * 1024 * 1024);
  extra.writeUInt32BE(extra.length);
  extra.write("free", 4);
  await importFile(
    a,
    Buffer.concat([payload, extra]),
    "resume.mp4",
    "new:断点",
    "video",
  );
  const cid = (await a("collections")).items[0].id;
  const samples = [];
  const cutoff = 2 * 1024 * 1024;
  proxy = createServer((req, res) => {
    const upstream = request(
      s.base + req.url,
      { method: req.method, headers: req.headers },
      async (response) => {
        res.writeHead(response.statusCode, response.headers);
        if (req.method !== "GET" || !req.url.includes("/downloads/")) {
          response.pipe(res);
          return;
        }
        const drop = samples.length === 0;
        const sample = {
          status: response.statusCode,
          requested: req.headers.range,
          returned: response.headers["content-range"],
          sent: 0,
        };
        samples.push(sample);
        for await (const buf of response) {
          const part = drop ? buf.subarray(0, cutoff - sample.sent) : buf;
          sample.sent += part.length;
          if (!res.write(part)) await once(res, "drain");
          if (drop && sample.sent === cutoff) {
            await sleep(350);
            res.destroy();
            return;
          }
        }
        res.end();
      },
    );
    upstream.on("error", () => res.destroy());
    req.pipe(upstream);
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  browser = await chromium.launch({ channel: "chrome" });
  const page = await browser.newPage({ locale: "zh-CN" });
  await page.goto(
    "http://127.0.0.1:" + proxy.address().port + "/collections/" + cid,
  );
  await page.getByLabel("用户名", { exact: true }).fill(owner.username);
  await page.getByLabel("密码", { exact: true }).fill(owner.password);
  const button = (name) => page.getByRole("button", { name, exact: true });
  await button("登录").click();
  await button("下载作品集（ZIP）").click();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    button("下载 ZIP").click(),
  ]);
  const failure = await Promise.race([
    download.failure(),
    sleep(12000, "timeout", { ref: false }),
  ]);
  console.log(browser.version(), { failure, samples });
  assert.equal(failure, null);
  const original = await a(download.url().split("/api/")[1]);
  assert.deepEqual(await readFile(await download.path()), original);
  assert.equal(samples[1].status, 206);
  assert.equal(samples[1].requested, "bytes=" + cutoff + "-");
} finally {
  await browser?.close();
  proxy?.closeAllConnections();
  proxy?.close();
  await s.close();
}
