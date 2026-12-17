import { test, expect } from "@playwright/test";
import {
  importFile,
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
    await row.getByLabel("藏品类别", { exact: true }).first().click();
    await page.getByRole("option", { name: "漫画", exact: true }).click();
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
    const settings = reader.getByRole("button", { name: "阅读设置" });
    const switchRtl = reader.getByRole("switch", { name: "从右向左" });
    await settings.click();
    await reader.getByRole("button", { name: "双页" }).click();
    await expect(
      reader.getByRole("switch", { name: "封面独立" }),
    ).toHaveAttribute("aria-checked", "true");
    await settings.click();
    await reader.getByLabel("下一页", { exact: true }).click();
    await expect(reader.locator("canvas")).toHaveCount(2);
    await settings.click();
    await switchRtl.click();
    await page.keyboard.press("Escape");
    await expect(settings).toHaveAttribute("aria-expanded", "false");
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
    await settings.click();
    await reader.getByRole("button", { name: "连续滚动" }).click();
    await expect(switchRtl).toHaveCount(0);
    await reader.locator(".pdf-stage").click();
    await expect(settings).toHaveAttribute("aria-expanded", "false");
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
      await expect(
        second.getByRole("combobox", { name: "阅读模式" }),
      ).toContainText("单页");
      const options = second.getByRole("button", { name: "阅读设置" });
      await options.click();
      await expect(
        second.getByRole("switch", { name: "从右向左" }),
      ).toHaveAttribute("aria-checked", "true");
      await options.click();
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
    await modal.getByRole("checkbox", { name: /确认加入已共享作品集/ }).check();
    await expect(submit).toBeEnabled();
    await modal.getByText("仅自己可见").click();
    await modal.locator("summary").click();
    await modal.getByLabel("藏品类别", { exact: true }).click();
    await page.getByRole("option", { name: "漫画", exact: true }).click();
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
    await page.getByLabel("藏品类别", { exact: true }).click();
    await page.getByRole("option", { name: "漫画", exact: true }).click();
    await page.getByLabel("文件格式", { exact: true }).click();
    await page.getByRole("option", { name: "PDF", exact: true }).click();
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
    await modal.getByLabel("同时加入作品集").click();
    await page.getByRole("option", { name: /Almanac/ }).click();
    const save = modal.getByRole("button", { name: "保存", exact: true });
    await expect(save).toBeDisabled();
    await modal.getByRole("checkbox", { name: "确认加入已共享作品集" }).check();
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
    const approval = modal.getByRole("checkbox", {
      name: /确认加入已共享作品集/,
    });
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

test("阅读栏在窄屏和横屏对齐，换文件沿用模式，重新打开以文件偏好为准", async ({
  page,
}) => {
  const s = await server(0, process.env.YO_TEST_START);
  try {
    const a = client(s.base);
    const login = { username: "owner", password: password() };
    await a("setup", { ...login, locale: "zh-CN", encrypted: false });
    await a("sessions", login);
    const first = "Coastal Field Notes 02 - Archipelago at Dusk.pdf";
    const second = "Mountains.pdf";
    const third = "New book.pdf";
    for (const name of [first, second, third])
      await importFile(a, pdf(name === third ? 12000 : 12), name, "", "pdf");
    await page.request.post(s.base + "/api/sessions", {
      headers: { "x-yochacha": "1" },
      data: await loginBody(s.base, login),
    });
    const r = page.locator(".pdf-reader");
    const open = async (name) => {
      await page.goto(s.base + "/media?view=grid");
      await page.getByRole("button", { name, exact: true }).click();
      await expect(r.locator(".capsule")).toBeVisible();
    };
    const settings = r.getByRole("button", { name: "阅读设置" });
    const mode = r.getByRole("combobox", { name: "阅读模式" });
    const zoom = r.getByRole("combobox", { name: "缩放" });
    const pick = async (control, label) => {
      await control.click();
      await page
        .locator("dialog.viewer")
        .getByRole("option", { name: label, exact: true })
        .click();
    };
    const checkBar = async (width, height) => {
      await page.setViewportSize({ width, height });
      const metrics = await r.evaluate((root) => {
        const rect = (selector) =>
          root.querySelector(selector).getBoundingClientRect();
        const bar = rect(".capsule");
        const centers = [
          ".pdf-bar > span",
          ".pdf-bar svg",
          ".pdf-bar button:last-child svg",
        ].map((selector) => {
          const b = rect(selector);
          return b.y + b.height / 2;
        });
        return {
          error: Math.max(...centers) - Math.min(...centers),
          spill: Math.max(
            ...[".capsule", ".navigation"].map((selector) => {
              const el = root.querySelector(selector);
              return el.scrollWidth - el.clientWidth;
            }),
          ),
          visible:
            bar.x >= 0 && bar.right <= innerWidth && bar.bottom <= innerHeight,
          height: bar.height,
        };
      });
      expect(metrics.error).toBeLessThanOrEqual(1);
      expect(metrics.spill).toBeLessThanOrEqual(1);
      expect(metrics.visible).toBe(true);
      expect(metrics.height).toBeLessThanOrEqual(60);
    };
    await open(first);
    await checkBar(1200, 800);
    await pick(mode, "双页");
    await pick(zoom, "125%");
    await settings.click();
    const cover = r.getByRole("switch", { name: "封面独立" });
    await cover.click();
    await expect(r.locator(".paired")).toHaveCount(1);
    await r.getByLabel("关闭预览").click();
    await open(second);
    await expect(mode).toContainText("双页");
    await expect(zoom).toContainText("100%");
    await checkBar(320, 640);
    await expect(mode).toBeHidden();
    await settings.click();
    await expect(cover).toHaveAttribute("aria-checked", "true");
    await pick(zoom, "125%");
    await expect(zoom).toContainText("125%");
    await pick(zoom, "100%");
    await checkBar(740, 320);
    expect(
      await r
        .locator(".settings")
        .evaluate((el) => el.scrollHeight <= el.clientHeight + 1),
    ).toBe(true);
    await checkBar(390, 844);
    await r.getByRole("button", { name: "连续滚动" }).click();
    await page.reload();
    await expect(r.locator(".roll")).toBeVisible();
    await r.getByRole("button", { name: "缩略图" }).click();
    await r.locator(".mini button").nth(2).click();
    await expect(r.getByLabel("跳转到页")).toHaveValue("3");
    await r.locator(".pdf-stage").click();
    await expect(r.locator(".mini")).toHaveCount(0);
    await r.locator(".pdf-stage").click();
    await expect(settings).toBeHidden();
    await r.locator(".pdf-stage").click();
    await expect(settings).toBeVisible();
    await open(first);
    await checkBar(1024, 768);
    await expect(mode).toContainText("双页");
    await expect(zoom).toContainText("125%");
    await expect(r.locator(".paired")).toBeVisible();
    await open(third);
    await expect(mode).toContainText("连续滚动");
    // At 300% this document exceeds browser limits on CSS element heights.
    await pick(zoom, "300%");
    const jump = r.getByLabel("跳转到页");
    const onPage = async (n) => {
      const canvas = r.locator(`canvas[aria-label="${n}"]`);
      await expect(canvas).toHaveCSS("opacity", "1");
      await expect(canvas).toBeInViewport();
      await expect(jump).toHaveValue(String(n));
    };
    await jump.fill("12000");
    await jump.press("Enter");
    await onPage(12000);
    await page.keyboard.press("ArrowLeft");
    await onPage(11999);
    await page.keyboard.press("Home");
    await onPage(1);
    await pick(zoom, "100%");
    await pick(mode, "单页");
    await page.reload();
    await expect(mode).toContainText("单页");
    await checkBar(320, 640);
    await jump.fill("12000");
    await jump.press("Enter");
    await onPage(12000);
    await checkBar(320, 640);
    await checkBar(361, 780);
  } finally {
    await s.close();
  }
});
