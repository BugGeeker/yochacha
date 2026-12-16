import { test, expect } from "@playwright/test";
import {
  loginBody,
  server,
  client,
  password,
  published,
} from "../support/api.mjs";
import { pdf } from "../support/pdf.mjs";
test("按作品预览 PDF，选择类别、采纳署名并跨设备阅读", async ({
  page,
  browser,
}) => {
  const s = await server(0, process.env.YO_TEST_START);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  try {
    const a = client(s.base),
      login = { username: "reader", password: password() };
    await a("setup", { ...login, locale: "zh-CN", encrypted: false });
    await a("sessions", login);
    async function enter(p, url) {
      await p.request.post(s.base + "/api/sessions", {
        headers: { "x-yochacha": "1" },
        data: await loginBody(s.base, login),
      });
      await p.goto(url);
    }
    await enter(page, s.base);
    await page
      .getByRole("button", { name: "导入", exact: true })
      .first()
      .click();
    const dlg = page.getByRole("dialog");
    await dlg.locator('input[accept*="pdf"]').setInputFiles(
      [
        "Seasons 02 - May",
        "Seasons 01 - April",
        "ABC - Blue",
        "ABC - Green",
      ].map((name) => ({
        name: name + ".pdf",
        mimeType: "application/pdf",
        buffer: pdf(6, 0, true, 4),
      })),
    );
    await expect(dlg.locator("details")).toHaveCount(3);
    await dlg.getByText("合为作品集").click();
    await expect(dlg.locator("details")).toHaveCount(2);
    await dlg.getByText("撤销").click();
    const row = dlg.locator("details").filter({ hasText: "Seasons" }).first();
    await row.locator("summary").click();
    await row
      .getByLabel("藏品类别", { exact: true })
      .first()
      .selectOption("comic");
    await row
      .locator(".unit")
      .first()
      .getByText("采纳署名", { exact: false })
      .click();
    await page.setViewportSize({ width: 360, height: 700 });
    expect(
      await dlg.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    ).toBe(true);
    await dlg.getByRole("button", { name: "导入 4 项" }).click();
    await expect(dlg).toHaveCount(0);
    const album = (await a("collections")).items[0];
    expect(album.category).toBe("comic");
    await expect
      .poll(async () => (await a("collections/" + album.id)).items.length)
      .toBe(2);
    const volumes = (await a("collections/" + album.id)).items;
    await published(a, volumes[0].id);
    expect(volumes.map((v) => v.edition)).toEqual([1, 2]);
    expect(volumes[0].author).toBe("Studio Sample");
    expect(volumes[1].author).toBeFalsy();
    await page.goto(s.base);
    await page.getByRole("button", { name: "Seasons", exact: true }).click();
    await page
      .getByRole("button", { name: "Seasons 01 - April", exact: true })
      .click();
    const reader = page.locator(".pdf-reader");
    await expect(reader.locator("canvas").first()).toHaveCSS("opacity", "1");
    expect(
      await reader
        .locator(".pdf-bar")
        .evaluate((el) => el.getBoundingClientRect().height),
    ).toBeLessThan(90);
    await reader.getByLabel("阅读模式").selectOption("double");
    await reader.getByLabel("下一页", { exact: true }).click();
    await expect(reader.locator("canvas")).toHaveCount(2);
    await reader.getByText("从左向右").click();
    await page.keyboard.press("ArrowLeft");
    await expect(reader.getByLabel("跳转到页")).toHaveValue("4");
    await expect(reader.locator("canvas")).toHaveCount(1);
    await expect(reader.locator('canvas[aria-label="4"]')).toHaveCSS(
      "opacity",
      "1",
    );
    await page.keyboard.press("ArrowLeft");
    await expect(reader.getByLabel("跳转到页")).toHaveValue("5");
    await page.keyboard.press("ArrowRight");
    await expect(reader.getByLabel("跳转到页")).toHaveValue("4");
    await reader.getByLabel("阅读模式").selectOption("scroll");
    await expect(reader.locator(".roll")).toHaveCount(1);
    await expect
      .poll(
        async () =>
          (await a("assets/" + volumes[0].id + "/reading-position")).page,
      )
      .toBe(4);
    const url = page.url();
    await reader.getByLabel("关闭预览").click();
    await expect(reader).toHaveCount(0);
    const second = await browser.newPage({ locale: "zh-CN" });
    try {
      await enter(second, url);
      await expect(second.getByLabel("跳转到页")).toHaveValue("4");
      await expect(second.getByLabel("阅读模式")).toHaveValue("single");
      await expect(second.getByText("从右向左")).toBeVisible();
      // Drop the tab while a PUT is still in flight. The browser cannot wait
      // for the failed fetch handler during navigation.
      const pending = "**/reading-position";
      let release;
      const hold = new Promise((resolve) => {
        release = resolve;
      });
      await second.route(
        pending,
        async (route) => {
          if (route.request().method() !== "PUT") return route.continue();
          await hold;
          await route.abort().catch(() => {});
        },
        { times: 1 },
      );
      const write = second.waitForRequest(
        (r) => r.method() === "PUT" && r.url().endsWith("/reading-position"),
      );
      await second.getByLabel("下一页", { exact: true }).click();
      try {
        await write;
        expect(
          await second.evaluate(() =>
            Object.keys(localStorage).some(
              (k) =>
                k.includes("/pending/") &&
                JSON.parse(localStorage.getItem(k)).page === 5,
            ),
          ),
        ).toBe(true);
        await second.reload();
      } finally {
        release();
      }
      await expect(second.getByLabel("跳转到页")).toHaveValue("5", {
        timeout: 4000,
      });
      await expect
        .poll(
          async () =>
            (await a("assets/" + volumes[0].id + "/reading-position")).page,
        )
        .toBe(5);
      // A stale tablet must not rewind the newer owner's revision.
      const path = "assets/" + volumes[0].id + "/reading-position";
      await a(path, { ...(await a(path)), page: 6 }, "PUT");
      await second.getByLabel("上一页", { exact: true }).click();
      await expect(second.getByText("阅读进度已在其他设备更新")).toBeVisible();
      expect((await a(path)).page).toBe(6);
    } finally {
      await second.close();
    }
    expect(errors).toEqual([]);
  } finally {
    await s.close();
  }
});

test("共享匹配需要确认，可以改成私有单件并按类别筛选", async ({ page }) => {
  const s = await server(0, process.env.YO_TEST_START);
  try {
    const a = client(s.base),
      b = client(s.base);
    const owner = { username: "host", password: password() },
      guest = { username: "guest", password: password() };
    await a("setup", { ...owner, locale: "zh-CN", encrypted: false });
    await a("sessions", owner);
    await a("admin/users", guest);
    await b("sessions", guest);
    await b("me/password", { password: password() });
    const c = await a("collections", { title: "Almanac", category: "comic" });
    await a("collections/" + c.id + "/shares", { username: guest.username });
    await page.request.post(s.base + "/api/sessions", {
      headers: { "x-yochacha": "1" },
      data: await loginBody(s.base, owner),
    });
    await page.goto(s.base);
    await page
      .getByRole("button", { name: "导入", exact: true })
      .first()
      .click();
    const modal = page.getByRole("dialog");
    await modal.locator('input[accept*="pdf"]').setInputFiles({
      name: "Almanac 01.pdf",
      mimeType: "application/pdf",
      buffer: pdf(1),
    });
    const submit = modal.getByRole("button", { name: "导入 1 项" });
    await expect(submit).toBeDisabled();
    await modal.getByLabel(/确认加入已共享作品集/).check();
    await expect(submit).toBeEnabled();
    await modal.getByText("仅自己可见").click();
    await modal.locator("summary").click();
    await modal.getByLabel("藏品类别", { exact: true }).selectOption("comic");
    await submit.click();
    await expect(modal).toHaveCount(0);
    await expect
      .poll(
        async () =>
          (await a("gallery?view=assets&category=comic")).items.length,
      )
      .toBe(1);
    expect((await a("collections/" + c.id)).items).toHaveLength(0);
    await page.goto(s.base);
    await page
      .getByRole("button", { name: "筛选", exact: true })
      .first()
      .click();
    await page.getByLabel("藏品类别", { exact: true }).selectOption("comic");
    await page.getByLabel("文件格式", { exact: true }).selectOption("pdf");
    await expect(page).toHaveURL(/filter=/);
    await page.getByText("按分卷", { exact: true }).click();
    await expect(page).toHaveURL(/media\?/);
    await page.getByRole("button", { name: "Almanac 01", exact: true }).click();
    await expect(page.locator(".pdf-reader canvas")).toHaveCSS("opacity", "1");
    await expect(page.getByLabel("跳转到页")).toHaveCount(0);
    await page.getByLabel("关闭预览").click();
    await page.goto(s.base + "/media?view=grid");
    await page.getByRole("button", { name: "更多操作" }).first().click();
    await page.getByRole("menuitem", { name: "作品详情" }).click();
    await modal.getByLabel("同时加入作品集").selectOption(c.id);
    const save = modal.getByRole("button", { name: "保存", exact: true });
    await expect(save).toBeDisabled();
    await modal.getByLabel("确认加入已共享作品集").check();
    await save.click();
    await expect(modal).toHaveCount(0);
    expect((await a("collections/" + c.id)).items).toHaveLength(1);
  } finally {
    await s.close();
  }
});

test("共享名单变化时只重新确认，不重复上传 PDF", async ({ page }) => {
  const s = await server(0, process.env.YO_TEST_START);
  try {
    const a = client(s.base),
      owner = { username: "owner", password: password() };
    await a("setup", { ...owner, locale: "zh-CN", encrypted: false });
    await a("sessions", owner);
    const c = await a("collections", { title: "Seasons" });
    const path = "collections/" + c.id + "/shares";
    async function shareWith(username) {
      const user = { username, password: password() };
      const guest = client(s.base);
      await a("admin/users", user);
      await guest("sessions", user);
      await guest("me/password", { password: password() });
      return a(path, { username });
    }
    const original = await shareWith("first");
    await page.request.post(s.base + "/api/sessions", {
      headers: { "x-yochacha": "1" },
      data: await loginBody(s.base, owner),
    });
    await page.goto(s.base);
    await page
      .getByRole("button", { name: "导入", exact: true })
      .first()
      .click();
    const modal = page.getByRole("dialog");
    await modal.locator('input[accept*="pdf"]').setInputFiles({
      name: "Seasons 01.pdf",
      mimeType: "application/pdf",
      buffer: pdf(1),
    });
    const approval = modal.getByLabel(/确认加入已共享作品集/);
    await approval.check();
    await a(path + "/" + original.id, undefined, "DELETE");
    await shareWith("second");
    let uploads = 0;
    page.on("request", (req) => {
      if (req.method() === "PUT" && req.url().includes("/items/")) uploads++;
    });
    await modal.getByRole("button", { name: "导入 1 项" }).click();
    await expect(modal.getByText("共享范围已变化，请重新确认")).toBeVisible();
    const retry = modal.getByRole("button", { name: "继续导入" });
    await expect(retry).toBeDisabled();
    await approval.check();
    await retry.click();
    await expect(modal).toHaveCount(0);
    await expect
      .poll(async () => (await a("collections/" + c.id)).items.length)
      .toBe(1);
    expect(uploads).toBe(1);
  } finally {
    await s.close();
  }
});
