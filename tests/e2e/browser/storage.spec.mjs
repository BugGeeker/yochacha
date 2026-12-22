import { expect, test } from "@playwright/test";
import { join } from "node:path";
import { client, loginBody, password, server } from "../support/api.mjs";

test("资料库大小按需统计，刷新不保存设置，失败保留上次数据", async ({
  page,
}) => {
  const s = await server(0);
  const login = { username: "owner", password: password() };
  const headers = { "x-yochacha": "1" };
  try {
    await client(s.base)("setup", {
      ...login,
      encrypted: false,
      locale: "zh-CN",
    });
    await page.request.post(s.base + "/api/sessions", {
      headers,
      data: await loginBody(s.base, login),
    });
    const calls = [];
    page.on("request", (r) => {
      if (/\/admin\/(storage|settings)$/.test(r.url())) calls.push(r.method());
    });
    await page.goto(s.base + "/settings");
    const tab = page.getByRole("button", { name: "存储与加密" });
    await expect(tab).toBeVisible();
    expect(calls).toEqual([]);
    await tab.click();
    const panel = page.locator(".library-size");
    const refresh = panel.getByRole("button");
    const total = panel.locator(".total");
    await expect(panel.locator("dd")).toHaveText([
      "0 B",
      "0 B",
      "0 B",
      /\d+ (KB|MB)/,
    ]);
    await expect(total).toHaveText(
      await panel.locator("dd").last().innerText(),
    );
    await page.route(
      "**/api/admin/storage",
      (route) => route.fulfill({ status: 503 }),
      { times: 1 },
    );
    await refresh.click();
    await expect(panel.getByRole("alert")).toContainText("上次统计");
    await expect(refresh).toHaveText("重试");
    await expect(total).toBeVisible();
    const gb = 2 ** 30;
    await page.route("**/api/admin/storage", (route) =>
      route.fulfill({
        json: {
          images: 768 * gb,
          videos: 640 * gb,
          pdf: 112 * gb,
          database: 16 * gb,
        },
      }),
    );
    await refresh.click();
    await expect(total).toHaveText("1.50 TB");
    await expect(panel.getByRole("alert")).toHaveCount(0);
    expect(calls).toEqual(["GET", "GET", "GET"]);
    for (const width of [1280, 375, 320]) {
      await page.setViewportSize({ width, height: 830 });
      const boxes = await panel
        .locator("dt")
        .evaluateAll((items) =>
          items.map((el) => el.getBoundingClientRect().top),
        );
      expect(new Set(boxes).size).toBe(width === 1280 ? 1 : 2);
      const bar = await panel.locator(".breakdown").boundingBox();
      const images = await panel
        .locator(".breakdown span")
        .first()
        .boundingBox();
      expect(images.width / bar.width).toBeCloseTo(0.5);
      if (process.env.YO_LAYOUT)
        await page.screenshot({
          path: join(process.env.YO_LAYOUT, "storage-" + width + ".png"),
        });
    }
    for (const locale of ["zh-TW", "en-US", "ja-JP", "ko-KR"]) {
      await page.request.patch(s.base + "/api/me/language", {
        headers,
        data: { locale },
      });
      await page.reload();
      await page.locator(".settings-tabs button").nth(2).click();
      await expect(total).toHaveText("1.50 TB");
      await expect(panel.getByRole("heading")).not.toHaveText("资料库大小");
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(320);
    }
  } finally {
    await s.close();
  }
});
