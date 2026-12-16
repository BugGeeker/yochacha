import { test, expect } from "@playwright/test";
import {
  server,
  client,
  loginBody,
  password,
  publishedBatch,
} from "../support/api.mjs";
import { readingFixture } from "../support/reading-fixture.mjs";

test.use({
  viewport: { width: 390, height: 844 },
  reducedMotion: "no-preference",
});

async function album(s, page, count) {
  const api = client(s.base);
  const login = { username: "reader", password: password() };
  await api("setup", { ...login, locale: "zh-CN", encrypted: false });
  await api("sessions", login);
  const batch = await api("imports", {
    request: password(),
    processing: {},
    items: Array.from({ length: count }, (_, i) => ({
      group: "new:图集",
      kind: "image",
      name: i + ".jpg",
    })),
  });
  const jpeg = readingFixture();
  for (const id of batch.items)
    await api("imports/" + batch.id + "/items/" + id, jpeg, "PUT");
  await api("imports/" + batch.id + "/commit", {});
  await publishedBatch(api, batch);
  await page.request.post(s.base + "/api/sessions", {
    headers: { "x-yochacha": "1" },
    data: await loginBody(s.base, login),
  });
  const path = "/collections/" + (await api("collections")).items[0].id;
  const { items } = await api(path.slice(1) + "/items");
  return { url: s.base + path, items };
}

test("缩略图首屏慢响应后刷新列表，已显示的图片保持挂载且不重复下载", async ({
  page,
}) => {
  const s = await server(0);
  const events = Promise.withResolvers();
  try {
    const { url } = await album(s, page, 4);
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "connection", {
        value: { effectiveType: "4g", downlink: 10, rtt: 20 },
      });
      // WebKit 不将 Playwright 拦截请求的等待计入资源耗时。
      // 统一模拟冷缓存下的慢响应，沿用浏览器实际派发的资源记录。
      const duration = Object.getOwnPropertyDescriptor(
        PerformanceEntry.prototype,
        "duration",
      ).get;
      Object.defineProperty(PerformanceResourceTiming.prototype, "duration", {
        get() {
          return this.name.includes("/variants/") ? 180 : duration.call(this);
        },
      });
    });
    await page.route("**/api/events", async (route) => {
      await events.promise;
      await route.continue();
    });
    const requests = [];
    page.on("request", (r) => {
      if (/\/variants\/|\/assets\/thumbnails\?/.test(r.url()))
        requests.push(r.url());
    });
    await page.goto(url + "?view=grid");
    const images = page.locator(".wall img");
    await expect(images).toHaveCount(4);
    const nodes = await images.elementHandles();
    await Promise.all(nodes.map((n) => n.evaluate((img) => img.decode())));
    await page.route("**/collections/*/items?*", async (route) => {
      const response = await route.fetch();
      const detail = await response.json();
      detail.album.title = "已刷新";
      await route.fulfill({ response, json: detail });
    });
    events.resolve();
    await expect(page.locator(".gallery-heading h1")).toHaveText("已刷新");
    expect(requests).toHaveLength(4);
    for (const node of nodes)
      expect(
        await node.evaluate((img) => img.isConnected && img.naturalWidth > 0),
      ).toBe(true);
  } finally {
    events.resolve();
    await s.close();
  }
});

test("连续阅读快速跳转后阅读图延迟，先显示缩略图并自动换回清晰图", async ({
  page,
}) => {
  const s = await server(0);
  const response = Promise.withResolvers();
  try {
    const { url, items } = await album(s, page, 16);
    const card = items[12];
    let attempts = 0;
    await page.route(
      "**/variants/" + card.mainImage + "?reading=960",
      async (route) => {
        attempts++;
        await response.promise;
        await route.continue();
      },
    );
    await page.goto(url);
    const row = page.locator("#read-" + card.id);
    await row.evaluate((el) => el.scrollIntoView({ block: "center" }));
    const photo = row.locator(".read-image");
    await expect(photo).toBeInViewport();
    await expect.poll(() => attempts).toBe(1);
    await expect(photo.locator(".read-preview")).toHaveJSProperty(
      "naturalWidth",
      640,
      { timeout: 3000 },
    );
    const preview = await photo.locator(".read-preview").elementHandle();
    await photo.click();
    await expect(page.locator(".frame img")).toHaveJSProperty(
      "naturalWidth",
      1600,
    );
    await page.getByRole("button", { name: "关闭预览" }).click();
    expect(await preview.evaluate((el) => el.isConnected)).toBe(true);
    response.resolve();
    await expect(photo).toHaveAttribute("aria-busy", "false");
    await expect(photo.locator("img")).toHaveCount(1);
    await expect(photo.locator("img")).toHaveJSProperty("naturalWidth", 960);
    expect(attempts).toBe(1);
  } finally {
    response.resolve();
    await s.close();
  }
});

test("连续阅读请求停滞后原地重试，无需滚动", async ({ page }) => {
  const s = await server(0);
  const stalled = Promise.withResolvers();
  try {
    const { url, items } = await album(s, page, 1);
    await page.clock.install();
    let attempts = 0;
    await page.route(
      "**/variants/" + items[0].mainImage + "?reading=960",
      async (route) => {
        if (++attempts === 1) await stalled.promise;
        await route.continue();
      },
    );
    await page.goto(url);
    const photo = page.locator(".read-image");
    await expect(photo.locator(".read-preview")).toHaveJSProperty(
      "naturalWidth",
      640,
    );
    await page.clock.fastForward(15000);
    await expect(photo).toHaveAttribute("aria-busy", "false");
    await expect(photo.locator("img")).toHaveJSProperty("naturalWidth", 960);
    expect(attempts).toBe(2);
  } finally {
    stalled.resolve();
    await s.close();
  }
});

test("阅读图解码失败时保留预览，重新下载成功后再替换", async ({ page }) => {
  const s = await server(0);
  const retry = Promise.withResolvers();
  try {
    const { url, items } = await album(s, page, 1);
    let attempts = 0;
    await page.route(
      "**/variants/" + items[0].mainImage + "?reading=960",
      async (route) => {
        if (++attempts > 1) await retry.promise;
        await route.continue();
      },
    );
    await page.addInitScript(() => {
      const decode = HTMLImageElement.prototype.decode;
      let failed = false;
      HTMLImageElement.prototype.decode = function () {
        if (
          !failed &&
          this.closest(".read-image") &&
          this.naturalWidth === 960
        ) {
          failed = true;
          return Promise.reject(
            new DOMException("图片解码失败", "EncodingError"),
          );
        }
        return decode.call(this);
      };
    });
    await page.goto(url);
    const photo = page.locator(".read-image");
    await expect.poll(() => attempts, { timeout: 3000 }).toBe(2);
    await expect(photo.locator(".read-preview")).toHaveJSProperty(
      "naturalWidth",
      640,
    );
    await expect(photo).toHaveAttribute("aria-busy", "true");
    retry.resolve();
    await expect(photo).toHaveAttribute("aria-busy", "false");
    await expect(photo.locator("img")).toHaveJSProperty("naturalWidth", 960);
    expect(attempts).toBe(2);
  } finally {
    retry.resolve();
    await s.close();
  }
});
