import { chromium } from "@playwright/test";
import {
  client,
  server,
  password,
  loginBody,
  importFile,
} from "../support/api.mjs";
import { pdf } from "../support/pdf.mjs";
import { performance } from "node:perf_hooks";
import { join } from "node:path";
import assert from "node:assert/strict";
const s = await server(0, process.env.YO_TEST_START);
const browser = await chromium.launch({ channel: "chrome" });
try {
  const a = client(s.base),
    login = { username: "reader", password: password() };
  await a("setup", { ...login, locale: "zh-CN", encrypted: false });
  await a("sessions", login);
  const compact = process.env.YO_PDF_LAYOUT !== "interleaved";
  const bytes = pdf(52, 16 * 1024 * 1024, compact);
  const id = await importFile(a, bytes, "群岛 · 夏日刊.pdf", "", "pdf");
  const page = await browser.newPage({
    locale: "zh-CN",
    reducedMotion: "reduce",
    viewport: { width: 1260, height: 830 },
  });
  const capture = async (name) => {
    if (name !== "pdf-import" && name !== "pdf-gallery") {
      await page.waitForFunction(() => {
        const bar = document.querySelector(".pdf-bar");
        return (
          bar &&
          bar.clientHeight > 0 &&
          bar.clientHeight <= 100 &&
          getComputedStyle(document.querySelector(".viewer")).opacity === "1"
        );
      });
    }
    if (process.env.YO_PDF_SHOTS)
      await page.screenshot({
        path: join(process.env.YO_PDF_SHOTS, name + ".png"),
      });
  };
  await page.request.post(s.base + "/api/sessions", {
    headers: { "x-yochacha": "1" },
    data: await loginBody(s.base, login),
  });
  await page.goto(s.base);
  await page.getByRole("button", { name: "导入", exact: true }).first().click();
  await page.locator('input[accept*="pdf"]').setInputFiles(
    [
      "群岛 第1巻",
      "群岛 第2巻",
      "海岸线 01 - 风",
      "海岸线 02 - 雨",
      "远方 - 山林",
      "远方 - 湖泊",
      "夏日图鉴",
    ].map((name, i) => ({
      name: name + ".pdf",
      mimeType: "application/pdf",
      buffer: pdf(4 + i),
    })),
  );
  await page.waitForFunction(
    () =>
      document.querySelectorAll("summary canvas").length === 5 &&
      Array.from(document.querySelectorAll("summary canvas")).every(
        (c) => c.width !== 300,
      ),
  );
  await capture("pdf-import");
  if (process.env.YO_PDF_SHOTS) {
    await page.getByRole("button", { name: "导入 7 项" }).click();
    await page.getByRole("dialog").waitFor({ state: "detached" });
    for (let i = 0; i < 100; i++) {
      if ((await a("gallery?view=assets&format=pdf")).items.length === 8) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    await page.goto(s.base);
    await page.waitForFunction(
      () =>
        document.querySelectorAll(".wall img").length === 6 &&
        Array.from(document.querySelectorAll(".wall img")).every(
          (img) => img.naturalWidth > 0,
        ),
    );
    await capture("pdf-gallery");
  } else await page.keyboard.press("Escape");
  await page.goto(s.base + "/media?view=grid");
  const card = page.getByRole("button", {
    name: "群岛 · 夏日刊.pdf",
    exact: true,
  });
  await card.waitFor({ timeout: 6000 });
  let ranges = 0,
    rangeBytes = 0;
  page.on("response", (r) => {
    if (
      r.url().includes("/assets/" + id + "/variants/") &&
      r.status() === 206
    ) {
      ranges++;
      rangeBytes += Number(r.headers()["content-length"]);
    }
  });
  const start = performance.now();
  await card.click();
  const reader = page.locator(".pdf-reader");
  async function rendered(n) {
    await reader.locator('canvas[aria-label="' + n + '"]').evaluate(
      (c) =>
        new Promise((done) => {
          function check() {
            if (c.width > 0 && getComputedStyle(c).opacity === "1") done();
            else requestAnimationFrame(check);
          }
          check();
        }),
      undefined,
      { timeout: 15000 },
    );
    return Math.round(performance.now() - start);
  }
  const first = await rendered(1);
  await page.keyboard.press("End");
  const last = await rendered(52);
  await page.keyboard.press("Home");
  const back = await rendered(1);
  console.log({
    compact,
    firstMs: first,
    lastJumpMs: last - first,
    returnMs: back - last,
    ranges,
    rangeBytes,
    total: bytes.length,
  });
  assert(ranges > 0);
  if (compact) assert(rangeBytes < bytes.length);
  await reader.getByRole("combobox", { name: "阅读模式" }).click();
  await page.getByRole("option", { name: "双页", exact: true }).click();
  await reader.getByLabel("下一页", { exact: true }).click();
  await rendered(2);
  await rendered(3);
  await capture("pdf-spread");
  await page.setViewportSize({ width: 390, height: 844 });
  const settings = reader.getByRole("button", { name: "阅读设置" });
  await settings.click();
  await reader.getByRole("button", { name: "单页" }).click();
  await settings.click();
  await rendered(2);
  await capture("pdf-mobile");
  await reader.getByLabel("关闭预览").click();
  await reader.waitFor({ state: "detached" });
  assert.equal(await page.locator(".pdf-reader canvas").count(), 0);
} finally {
  await browser.close();
  await s.close();
}
