import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { client, password, fixture, importFile } from "../support/api.mjs";
import { chromium } from "@playwright/test";
import assert from "node:assert/strict";
const webPort = process.env.YOCHACHA_DEV_WEB_PORT || "4517";
const apiPort = process.env.YOCHACHA_DEV_API_PORT || "4480";
const base = "http://127.0.0.1:" + webPort;
for (const url of [base, "http://127.0.0.1:" + apiPort]) {
  if (
    await fetch(url)
      .then(() => true)
      .catch(() => false)
  )
    throw Error("开发端口已在使用");
}
const data = await mkdtemp(join(tmpdir(), "yo-dev-"));
const dev = spawn("pnpm", ["dev"], {
  env: {
    ...process.env,
    YOCHACHA_DATA: data,
    YOCHACHA_BACKUPS: join(data, "backups"),
    YOCHACHA_DEV_WEB_PORT: webPort,
    YOCHACHA_DEV_API_PORT: apiPort,
    YOCHACHA_MEDIA: join(data, "objects"),
    YOCHACHA_BIND: "127.0.0.1:" + apiPort,
    YOCHACHA_SECURE: "0",
  },
  detached: true,
  stdio: "ignore",
});
let browser;
try {
  for (let n = 0; n < 180; n++) {
    if (
      await fetch(base + "/api/health")
        .then((r) => r.ok)
        .catch(() => false)
    )
      break;
    await sleep(300);
  }
  const r = client(base);
  assert.equal((await r("health")).status, "ok");
  browser = await chromium.launch({ channel: "chrome" });
  const page = await browser.newPage({ locale: "zh-CN" });
  const docs = await page.goto(base + "/docs");
  assert.equal(docs.status(), 200);
  await page
    .getByText("Yochacha API", { exact: false })
    .first()
    .waitFor({ timeout: 10000 });
  const spec = await (
    await page.request.get(base + "/docs/openapi.json")
  ).json();
  assert.equal(spec.info.title, "Yochacha API");
  assert(spec.tags.some((tag) => tag.name === "厂牌"));
  assert.equal(await page.locator(".opblock-tag").count(), spec.tags.length);
  assert.equal(
    spec.paths["/api/media/tickets"].post.operationId,
    "mediaTickets",
  );
  const operations = JSON.parse(
    await readFile(
      new URL(
        "../../../packages/api-client/scripts/operations.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  assert.equal(
    Object.values(spec.paths).flatMap(Object.values).length,
    operations.length,
  );
  for (const [method, path, id] of operations)
    assert.equal(spec.paths[path]?.[method.toLowerCase()]?.operationId, id);
  await page.goto(base);
  await page.getByLabel("用户名").waitFor({ timeout: 10000 });
  const login = { username: "dev", password: password() };
  await page.getByLabel("用户名").fill(login.username);
  await page.getByLabel("密码", { exact: true }).fill(login.password);
  await page.getByRole("button", { name: "创建画廊" }).click();
  await page
    .getByRole("button", { name: "个人菜单" })
    .waitFor({ timeout: 15000 });
  await r("sessions", login);
  const dataIn = fixture();
  const id = await importFile(r, dataIn, "临时.png", "");
  const path = "assets/" + id;
  const v = await r(path + "/playback");
  assert((await r(path + "/variants/" + v.id)).equals(dataIn));
  console.log(
    "PASS pnpm dev, Swagger UI, setup UI, health proxy, upload and read",
  );
} finally {
  await browser?.close();
  const exit = new Promise((resolve) => dev.once("exit", resolve));
  if (dev.exitCode === null) {
    process.kill(-dev.pid, "SIGTERM");
    await Promise.race([exit, sleep(2500)]);
  }
  await rm(data, { recursive: true, force: true });
}
