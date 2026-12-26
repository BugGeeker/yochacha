import { expect, test } from "@playwright/test";
import { server } from "../support/api.mjs";

const entry = /\/assets\/index-[\w-]+\.js$/;
const guard = /\/assets\/startup-[\w-]+\.js$/;
let service;
test.beforeAll(async () => {
  service = await server(0);
});
test.afterAll(async () => {
  await service?.close();
});

test("缺少必要能力时，主程序解析失败也能显示对应语言的升级提示", async ({
  page,
}) => {
  await page.route(entry, (route) =>
    route.fulfill({ contentType: "text/javascript", body: "const = ;" }),
  );
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "languages", {
      get: () => [location.search.slice(1)],
    });
    Object.hasOwn = undefined;
  });
  for (const [locale, lang, text] of [
    ["zh-CN", "zh-CN", "升级浏览器"],
    ["zh-Hant-HK", "zh-TW", "更新瀏覽器"],
    ["ja", "ja-JP", "ブラウザー"],
    ["ko", "ko-KR", "브라우저"],
    ["fr-FR", "en-US", "Update your browser"],
  ]) {
    await page.goto(service.base + "/?" + locale);
    const notice = page.locator("#startup");
    await expect(notice).toBeVisible();
    await expect(notice.locator("[data-message]")).toHaveAttribute(
      "lang",
      lang,
    );
    await expect(notice).toContainText(text);
    await expect(notice).toContainText("Chrome");
    await expect(notice.locator("a")).toBeHidden();
  }
});

test("首次渲染异常时保留独立的提示节点", async ({ page }) => {
  await page.addInitScript(() => {
    const insert = Node.prototype.insertBefore;
    Node.prototype.insertBefore = function (node, before) {
      if (this.id === "app" && node.nodeName === "MAIN")
        throw new Error("render failed");
      return insert.call(this, node, before);
    };
  });
  await page.goto(service.base);
  await expect(page.locator("#startup")).toContainText("页面加载失败");
});

test("首次渲染后不再等待后端响应，也不重新显示提示", async ({ page }) => {
  const { promise, resolve } = Promise.withResolvers();
  await page.clock.install();
  await page.route("**/api/status", async (r) => {
    await promise;
    await r.continue();
  });
  try {
    await page.goto(service.base);
    await expect(page.locator("#app main")).toBeVisible();
    await expect(page.locator("#startup")).toHaveCount(0);
    await page.clock.fastForward(12000);
    await expect(page.locator("#startup")).toHaveCount(0);
  } finally {
    resolve();
  }
});

test("健康检查能力缺失时保留升级提示，不显示连接中断", async ({ page }) => {
  await page.addInitScript(() => {
    AbortSignal.timeout = undefined;
  });
  await page.goto(service.base);
  await expect(page.locator("#startup")).toContainText("升级浏览器");
  await expect(page.locator("#app")).toBeEmpty();
});

test("入口请求失败可用键盘重试原地址，正常渲染后清理提示", async ({ page }) => {
  await page.route(entry, (r) => r.abort(), { times: 1 });
  const url = service.base + "/settings?test=1#account";
  await page.goto(url);
  await expect(page.locator("#startup")).toContainText("页面加载失败");
  await page.getByRole("link", { name: "重新加载" }).press("Enter");
  await expect(page.locator("#app main")).toBeVisible();
  await expect(page.locator("#startup")).toHaveCount(0);
  await expect(page).toHaveURL(url);
});

test("入口语法错误和首个路由加载失败不误报浏览器过旧", async ({ page }) => {
  await page.route(
    entry,
    (r) => r.fulfill({ contentType: "text/javascript", body: "const = ;" }),
    { times: 1 },
  );
  await page.goto(service.base);
  await expect(page.locator("#startup")).toContainText("页面加载失败");
  await page.route(/\/assets\/Manage-[\w-]+\.js$/, (r) => r.abort());
  await page.goto(service.base + "/settings");
  await expect(page.locator("#startup")).toContainText("页面加载失败");
});

test("主程序延迟十秒提示等待，继续加载后自动恢复", async ({ page }) => {
  const { promise, resolve } = Promise.withResolvers();
  await page.route(entry, async (r) => {
    await promise;
    await r.continue();
  });
  try {
    await page.goto(service.base, { waitUntil: "commit" });
    const notice = page.locator("#startup");
    await expect(notice).toBeAttached();
    await expect(notice).toBeHidden();
    // An unrelated module failing before the entry loads is not a startup error.
    await page.evaluate(
      () =>
        new Promise((resolve) => {
          const script = document.createElement("script");
          script.type = "module";
          script.src = "/assets/other-abcdefgh.js";
          script.onerror = () => resolve();
          document.head.append(script);
        }),
    );
    await expect(notice).toBeHidden();
    await expect(notice).toContainText("加载时间较长", { timeout: 15000 });
    await expect(notice).toBeVisible();
  } finally {
    resolve();
  }
  await expect(page.locator("#app main")).toBeVisible();
  await expect(page.locator("#startup")).toHaveCount(0);
});

test("保护脚本失效、可选能力缺失或后端离线不阻止应用接管", async ({ page }) => {
  await page.route(guard, (r) => r.abort());
  await page.route("**/api/**", (r) => r.abort());
  await page.addInitScript(() =>
    Object.defineProperty(navigator, "serviceWorker", { value: undefined }),
  );
  await page.goto(service.base);
  const offline = page.getByRole("alertdialog", { name: "连接暂时中断" });
  await expect(offline).toBeVisible();
  await expect(page.locator("#app main")).toBeVisible();
  await expect(page.locator("#startup")).toHaveCount(0);
  await page.unroute(guard);
  await page.reload();
  await expect(offline).toBeVisible();
  await expect(page.locator("#app main")).toBeVisible();
  await expect(page.locator("#startup")).toHaveCount(0);
});

test("所有脚本与主样式加载失败时仍可看到中英文提示", async ({ page }) => {
  await page.route("**/assets/**", (r) => r.abort());
  await page.goto(service.base);
  const notice = page.locator("#startup");
  await expect(notice).toBeHidden();
  await expect(notice).toBeVisible({ timeout: 15000 });
  await expect(notice).toContainText("已启用 JavaScript");
  await expect(notice).toContainText("JavaScript is enabled");
});

test.describe("禁用脚本", () => {
  test.use({ javaScriptEnabled: false });
  test("静态提示不依赖应用运行", async ({ page }) => {
    await page.goto(service.base);
    await expect(page.locator("#startup")).toBeVisible({ timeout: 15000 });
    await expect(
      page.getByRole("link", { name: "重新加载 / Reload" }),
    ).toBeVisible();
  });
});
