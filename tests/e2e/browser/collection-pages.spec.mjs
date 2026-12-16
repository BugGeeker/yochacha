import { test, expect } from "@playwright/test";
import { server } from "../support/api.mjs";
import { asset, collection, seedPages } from "../support/collection-pages.mjs";

test("大型作品集双向翻页、窗口淘汰、预览与阅读锚点", async ({ page }) => {
  const s = await server(0);
  const events = Promise.withResolvers();
  try {
    const { login, api } = await seedPages(s);
    const path = "/collections/" + collection;
    const full = [],
      requests = [];
    page.on("request", (r) => {
      const url = new URL(r.url());
      if (url.pathname === "/api" + path) full.push(url);
      if (url.pathname === "/api" + path + "/items")
        requests.push(url.searchParams);
    });
    await page.route("**/playback*", (r) => r.fulfill({ status: 404 }));
    await page.goto(s.base + path);
    await page.getByLabel("用户名", { exact: true }).fill(login.username);
    await page.getByLabel("密码", { exact: true }).fill(login.password);
    await page.getByRole("button", { name: "登录", exact: true }).click();
    const rows = page.locator(".reader article");
    const progress = page.locator(".progress");
    const row = (i) => page.locator("#read-" + asset(i));
    const center = (el) =>
      el.evaluate((e) => e.scrollIntoView({ block: "center" }));
    const ids = () =>
      rows.evaluateAll((ns) => ns.map((el) => el.dataset.reading));
    await expect(rows).toHaveCount(96);
    for (const [i, n] of [
      [95, 288],
      [287, 480],
      [479, 576],
      [671, 576],
    ]) {
      await center(row(i));
      await expect(row(i + 192)).toHaveCount(1);
      await expect(rows).toHaveCount(n);
      await expect(progress).toHaveText(i + 1 + " / 1200");
      expect(await ids()).toEqual(
        Array.from({ length: n }, (_, k) => asset(i + 193 - n + k)),
      );
    }
    await center(rows.first());
    await expect(row(96)).toHaveCount(1);
    await expect(progress).toHaveText("289 / 1200");
    await center(row(410));
    await expect.poll(() => new URL(page.url()).hash).toBe("#at-" + asset(410));
    // The initial jobs event can trigger an independent refresh after the
    // anchor loads. Measure navigation alone, then resume live updates.
    await page.route("**/api/events", async (route) => {
      await events.promise;
      await route.continue();
    });
    requests.length = 0;
    await page.reload();
    await expect(progress).toHaveText("411 / 1200");
    expect(requests.map((p) => p.get("around"))).toEqual([asset(410)]);
    events.resolve();
    await page.goto(s.base + path + "?media=" + asset(902));
    await expect(page.locator(".viewer small")).toHaveText("903 / 1200");
    await page.getByRole("button", { name: "关闭预览" }).click();
    await expect(progress).toHaveText("903 / 1200");
    await page
      .getByRole("button", { name: "回到顶部" })
      .last()
      .evaluate((el) => el.click());
    await expect(rows.first()).toHaveAttribute("data-reading", asset(0));
    await expect(progress).toHaveText("1 / 1200");
    // Invalidate the outgoing cursor. A fresh request should seek to the
    // current asset and never mix the old and new order.
    const detail = await api("collections/" + collection);
    await api(
      "collections/" + collection + "/order",
      {
        mode: "manual",
        revision: detail.revision,
        assetIds: detail.items.map((i) => i.id).reverse(),
      },
      "PUT",
    );
    await center(row(95));
    await expect(progress).toHaveText("1105 / 1200");
    await expect.poll(async () => (await ids())[0]).toBe(asset(143));
    expect(full).toEqual([]);
    await page
      .getByRole("button", { name: "编辑", exact: true })
      .first()
      .click();
    await expect(page.locator(".sort-item")).toHaveCount(1200);
    expect(full.length).toBeGreaterThan(0);
  } finally {
    events.resolve();
    await s.close();
  }
});

test("缩略图窗口前后翻页与刷新", async ({ page }) => {
  const s = await server(0);
  try {
    const { login } = await seedPages(s);
    const path = "/collections/" + collection + "?view=grid";
    await page.goto(s.base + path);
    await page.getByLabel("用户名", { exact: true }).fill(login.username);
    await page.getByLabel("密码", { exact: true }).fill(login.password);
    await page.getByRole("button", { name: "登录", exact: true }).click();
    await expect(page.locator(".tile").first()).toBeVisible();
    for (const n of [95, 287, 479, 671]) {
      const next = page.waitForResponse(
        (r) => r.url().includes("/items?") && r.url().includes("after="),
      );
      await page.evaluate(() =>
        window.scrollTo(0, document.documentElement.scrollHeight),
      );
      await next;
      await expect(page.locator("#read-" + asset(n))).toBeVisible();
      await expect
        .poll(() =>
          page.evaluate(
            () => document.documentElement.scrollHeight - scrollY - innerHeight,
          ),
        )
        .toBeGreaterThan(2000);
    }
    const prev = page.waitForResponse((r) => r.url().includes("before="));
    await page.evaluate(() => window.scrollTo(0, 0));
    await prev;
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(1000);
    const current = await page.locator(".tile").evaluateAll(
      (els) =>
        els.find((e) => {
          const r = e.getBoundingClientRect();
          return r.top < innerHeight / 2 && r.bottom > innerHeight / 2;
        })?.id,
    );
    expect(current).toBeTruthy();
    await page.waitForFunction(() => history.state?.reading?.anchor);
    await page.reload();
    await expect(page.locator("#" + current)).toBeVisible();
    expect(await page.locator(".tile").count()).toBeLessThan(65);
  } finally {
    await s.close();
  }
});

test("分页冲突重定位期间继续滚动，慢响应不覆盖新进度", async ({ page }) => {
  const s = await server(0);
  let resume;
  const paused = new Promise((resolve) => {
    resume = resolve;
  });
  try {
    const { login } = await seedPages(s);
    await page.route("**/playback*", (r) => r.fulfill({ status: 404 }));
    await page.goto(s.base + "/collections/" + collection);
    await page.getByLabel("用户名", { exact: true }).fill(login.username);
    await page.getByLabel("密码", { exact: true }).fill(login.password);
    await page.getByRole("button", { name: "登录", exact: true }).click();
    const center = (i) =>
      page
        .locator("#read-" + asset(i))
        .evaluate((e) => e.scrollIntoView({ block: "center" }));
    await center(95);
    await expect(page.locator(".reader article")).toHaveCount(288);
    let conflict = true;
    await page.route("**/items?*", async (route) => {
      const params = new URL(route.request().url()).searchParams;
      if (conflict && params.has("after")) {
        conflict = false;
        return route.fulfill({
          status: 409,
          json: { error: "作品集已变更，请刷新" },
        });
      }
      if (params.get("around") === asset(287)) await paused;
      await route.continue();
    });
    const waitFor = (i) =>
      page.waitForRequest(
        (r) => new URL(r.url()).searchParams.get("around") === asset(i),
      );
    const recovery = waitFor(287);
    await center(287);
    await recovery;
    await center(41);
    const current = waitFor(41);
    resume();
    await current;
    await expect(page.locator(".reader article")).toHaveCount(96);
    await expect(page.locator(".progress")).toHaveText("42 / 1200");
  } finally {
    resume();
    await s.close();
  }
});
