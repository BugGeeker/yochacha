import { publishedBatch } from "../support/api.mjs";
import { test, expect } from "@playwright/test";
import { server, client, fixture, password } from "../support/api.mjs";
import { mkdir, writeFile, rm, mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
const shot = async (page, name) => {
  if (process.env.YO_LAYOUT)
    await page.screenshot({ path: join(process.env.YO_LAYOUT, name + ".png") });
};
async function expectUnframedTile(tile) {
  await expect(tile).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(tile).toHaveCSS("box-shadow", "none");
  await expect(tile.locator(".row")).toHaveCSS("padding-inline-start", "0px");
  const preview = tile.locator(".preview");
  await expect(preview).toHaveCSS("border-radius", "11px");
  expect(
    await preview.evaluate((el) => getComputedStyle(el, "::after").content),
  ).toBe("none");
}
test("从加密初始化到浏览、锁定与恢复访问", async ({ page, browser }) => {
  const s = await server(4496);
  const dir = await mkdtemp(join(tmpdir(), "yo-upload-"));
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.name));
  const button = (name) =>
    page.getByRole("button", { name, exact: true }).first();
  const input = (name) => page.getByLabel(name, { exact: true });
  const click = (name) => button(name).click({ timeout: 8000 });
  const login = { username: "test", password: password() };
  async function signIn(p) {
    await p.getByLabel("用户名", { exact: true }).fill(login.username);
    await p.getByLabel("密码", { exact: true }).fill(login.password);
    await p.getByRole("button", { name: "登录", exact: true }).click();
  }
  try {
    console.log(
      "browser",
      browser.version(),
      process.env.YO_SILENT === "1" ? "silent" : "AAC",
    );
    await page.route("**/api/health", (route) => route.abort());
    await page.goto(s.base);
    await expect(button("重新连接")).toBeVisible();
    await page.unroute("**/api/health");
    await click("重新连接");
    await expect(input("初始化凭据")).toHaveCount(0);
    await shot(page, "setup");
    await input("用户名").fill(login.username);
    await page.getByRole("checkbox", { name: /加密媒体文件/ }).check();
    await input("密码").fill(login.password);
    await click("创建画廊");
    await expect(button("生成恢复密钥")).toBeVisible();
    await input("密码").fill(login.password);
    await click("生成恢复密钥");
    const key = await page.locator("code").innerText();
    await click("我已安全备份");
    await input("恢复密钥").fill(key);
    await click("验证并进入画廊");
    await expect(button("导入作品")).toBeVisible();
    await shot(page, "empty");
    await page.setViewportSize({ width: 375, height: 812 });
    await shot(page, "mobile");
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(375);
    await click("打开导航");
    await click("全部媒体");
    await page.setViewportSize({ width: 1280, height: 800 });
    const folder = join(dir, "习作");
    await mkdir(folder);
    const png = fixture();
    for (let i = 0; i < 24; i++) await writeFile(join(folder, i + ".png"), png);
    await click("导入");
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.locator("[webkitdirectory]").setInputFiles(folder);
    await page
      .locator("input[type=file]:not([webkitdirectory])")
      .setInputFiles({
        name: "声画.mp4",
        buffer: fixture(true, process.env.YO_SILENT === "1"),
        mimeType: "video/mp4",
      });
    await expect(page.getByLabel("作品集名称")).toHaveValue("习作");
    await input("创作者").fill("画室甲");
    await input("创作者").press("Enter");
    await click("导入 25 项");
    await expect(page.locator(".tile")).toHaveCount(2);
    await expectUnframedTile(page.locator(".tile").filter({ hasText: "习作" }));
    await click("创作者");
    await expect(page).toHaveURL(/\/creators$/);
    await page.getByRole("link", { name: /画室甲/ }).click();
    await expect(page).toHaveURL(/\/creators\/[^/]+$/);
    const creatorUrl = page.url();
    await click("习作");
    await expect(page).toHaveURL(/\/collections\/[^/]+$/);
    await expect(page.locator(".reader article")).toHaveCount(24);
    await expect(page.locator(".reader img").first()).toBeVisible();
    await page
      .locator(".reader article")
      .nth(12)
      .evaluate((n) => n.scrollIntoView({ block: "center" }));
    await expect(page.locator(".progress")).toHaveText("13 / 24");
    await expect(page).toHaveURL(/#at-[0-9a-f-]{36}$/);
    const readerUrl = page.url();
    const linked = await page.context().newPage();
    await linked.goto(readerUrl);
    await expect(linked.locator(".progress")).toHaveText("13 / 24");
    await linked.close();
    await page.reload();
    await expect(page.locator(".progress")).toHaveText("13 / 24");
    await expect(
      page.locator(".reader article").nth(12).locator("img"),
    ).toBeVisible();
    expect(await page.locator(".reader img").count()).toBeLessThan(10);
    await page.goBack();
    await expect(page).toHaveURL(creatorUrl);
    await page.goForward();
    await expect(page).toHaveURL(readerUrl);
    await expect(page.locator(".progress")).toHaveText("13 / 24");
    await page.evaluate(() => window.scrollTo(0, 0));
    await click("缩略图");
    await expect(page).toHaveURL(/view=grid/);
    await expect(page.locator(".preview").first()).toBeVisible();
    await expectUnframedTile(page.locator(".tile").first());
    const start = Date.now();
    await page.locator(".preview").first().click();
    await expect(page.locator(".frame img")).toHaveJSProperty("complete", true);
    expect(
      await page.locator(".frame img").evaluate((i) => i.naturalWidth),
    ).toBeGreaterThan(0);
    const next = Date.now();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByText("2 / 24")).toBeVisible();
    await expect(page).toHaveURL(/media=/);
    await page.reload();
    await expect(page.getByText("2 / 24")).toBeVisible();
    await expect(page.locator(".frame img")).toHaveJSProperty("complete", true);
    console.log("first/next image ms", next - start, Date.now() - next);
    await page.keyboard.press("Escape");
    await click("返回");
    await expect(page).toHaveURL(creatorUrl);
    await click("作品集");
    await click("声画.mp4");
    const video = page.locator("video");
    await expect(video).toBeVisible();
    await expect
      .poll(() => video.evaluate((v) => v.readyState))
      .toBeGreaterThanOrEqual(2);
    await video.evaluate(async (v) => {
      v.currentTime = 1;
      await v.play();
    });
    await expect.poll(() => video.evaluate((v) => v.ended)).toBe(true);
    await click("关闭预览");
    await click("全部媒体");
    await expect(page.locator(".tile").first()).toBeVisible();
    await expectUnframedTile(page.locator(".tile").first());
    const ids = new Set();
    for (let i = 0; i < 15; i++) {
      await page.evaluate((y) => window.scrollTo(0, y), i * 400);
      await page.waitForTimeout(60);
      for (const name of await page
        .locator(".preview")
        .evaluateAll((nodes) => nodes.map((n) => n.ariaLabel)))
        ids.add(name);
    }
    expect(ids.size).toBe(25);
    console.log(
      "seen",
      ids.size,
      "mounted",
      await page.locator(".tile").count(),
    );
    await click("快速隐藏");
    await expect(page.locator(".tile")).toHaveCount(0);
    await click("继续浏览");
    const other = await browser.newPage({ locale: "zh-CN" });
    await other.goto(s.base);
    await signIn(other);
    await other.getByRole("button", { name: "个人菜单" }).click();
    await click("个人菜单");
    await expect(
      other.getByRole("button", { name: "锁定所有设备" }),
    ).toBeVisible();
    await click("锁定所有设备");
    await expect(
      other.getByRole("button", { name: "登录", exact: true }),
    ).toBeVisible();
    await other.close();
    await signIn(page);
    await expect(page.locator(".tile")).toHaveCount(2);
    expect(errors).toEqual([]);
  } finally {
    await s.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("共享视频播放、下载入口与撤权", async ({ page, browserName }) => {
  const s = await server(4496);
  const owner = { username: "owner", password: password() };
  const viewer = { username: "viewer", password: password() };
  const a = client(s.base),
    b = client(s.base);
  try {
    await a("setup", { locale: "en-US", ...owner, encrypted: true });
    await a("sessions", owner);
    await a("vault/verify-recovery", await a("vault/setup", owner));
    await a("admin/users", viewer);
    await b("sessions", viewer);
    viewer.password = password();
    await b("me/password", viewer);
    await b("sessions", viewer);
    await b("vault/verify-recovery", await b("vault/setup", viewer));
    const { importFile } = await import("../support/api.mjs");
    const asset = await importFile(
      a,
      fixture(true, process.env.YO_SILENT === "1"),
      "片段.mp4",
      "new:影像",
      "video",
    );
    const c = (await a("collections")).items[0];
    await a(
      "collections/" + c.id,
      {
        title: c.title,
        creator: "工作室",
        issue: 9,
        revision: (await a("collections/" + c.id)).revision,
      },
      "PATCH",
    );
    const person = (await a("creators")).items[0];
    expect((await b("creators")).items).toHaveLength(0);
    await b("creators/" + person.id, { name: "其他" }, "PATCH", 404);
    expect((await b("gallery?creatorId=" + person.id)).items).toHaveLength(0);
    const filter = await a("filters", {
      query: "临时筛选",
      selected: [],
      include: false,
    });
    expect(await b("filters/" + filter.id)).toBeNull();
    const sharedLink = page.getByRole("button", { name: "与我共享" });
    await page.goto(s.base);
    await page.getByLabel("用户名", { exact: true }).fill(viewer.username);
    await page.getByLabel("密码", { exact: true }).fill(viewer.password);
    const initialShares = page.waitForResponse(
      s.base + "/api/shared?summary=true",
    );
    await page.getByRole("button", { name: "登录", exact: true }).click();
    await initialShares;
    await expect(page.locator(".sidebar")).toBeVisible();
    await expect(sharedLink).toHaveCount(0);
    await page.setViewportSize({ width: 375, height: 812 });
    const p = "collections/" + c.id + "/shares";
    const grant = await a(p, { username: viewer.username });
    await page.getByRole("button", { name: "打开导航" }).click();
    await expect(sharedLink).toBeVisible();
    await page.getByRole("button", { name: "作品集", exact: true }).click();
    await page.setViewportSize({ width: 1280, height: 800 });
    const shared = (await b("collections/" + c.id + "/items?grant=" + grant.id))
      .album;
    expect(shared.author).toBeNull();
    expect(shared.creatorId).toBeUndefined();
    expect(shared.issue).toBeUndefined();
    expect((await b("shared")).items[0].author).toBeNull();
    await expect
      .poll(
        async () => (await a("jobs?history=true&limit=500")).items[0].state,
        { timeout: 42000 },
      )
      .toBe("done");
    const playback = await a("assets/" + asset + "/playback");
    expect(playback.id).toBeTruthy();
    await expect(
      page.getByRole("button", { name: "设置", exact: true }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "个人菜单" }).click();
    await expect(page.getByRole("button", { name: "优化版" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "备份与恢复" })).toHaveCount(
      0,
    );
    await expect(page.getByRole("button", { name: "保存设置" })).toHaveCount(0);
    await page.getByRole("button", { name: "个人菜单", exact: true }).click();
    await sharedLink.click();
    await page.locator(".preview").click();
    await expect(page.locator(".reader video")).toBeVisible();
    expect(page.url()).not.toContain(grant.id);
    await page.getByRole("button", { name: "下载作品集（ZIP）" }).click();
    await expect(page.getByRole("dialog")).toContainText("1 项作品");
    const [archive] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "下载 ZIP" }).click(),
    ]);
    expect(await archive.failure()).toBeNull();
    expect(archive.suggestedFilename()).toBe(c.title + ".zip");
    await expect(
      page.getByRole("button", { name: "编辑", exact: true }),
    ).toHaveCount(0);
    await page.reload();
    await expect(page.locator(".reader video")).toBeVisible();
    await page.getByRole("button", { name: "缩略图" }).click();
    await page.locator('.preview[aria-label="片段.mp4"]').waitFor();
    const start = Date.now();
    await page.locator(".preview").click();
    const video = page.locator("video");
    await expect
      .poll(() => video.evaluate((v) => v.readyState))
      .toBeGreaterThanOrEqual(2);
    await expect(page.getByRole("button", { name: "下载视频" })).toBeVisible();
    console.log("first frame ms", Date.now() - start);
    await video.evaluate(async (v) => {
      v.currentTime = 0.7;
      await v.play();
    });
    await expect.poll(() => video.evaluate((v) => v.ended)).toBe(true);
    await video.evaluate((v) => {
      v.currentTime = 0.2;
    });
    await expect
      .poll(() => video.evaluate((v) => v.currentTime))
      .toBeCloseTo(0.2, 1);
    await a(p + "/" + grant.id, undefined, "DELETE");
    await expect(page.locator("video")).toHaveCount(0);
    await expect(page.locator(".preview")).toHaveCount(0);
    await expect(sharedLink).toHaveCount(0);
    await b(
      "assets/" + asset + "/variants/" + playback.id + "?grant=" + grant.id,
      undefined,
      "GET",
      404,
      { range: "bytes=1-999" },
    );
  } finally {
    await s.close();
  }
});

test("多页瀑布流与键盘编辑", async ({ page }) => {
  const s = await server(4496);
  const a = client(s.base);
  const login = { username: "collection", password: password() };
  try {
    await a("setup", { locale: "en-US", ...login, encrypted: false });
    await a("sessions", login);
    const items = Array.from({ length: 104 }, (_, i) => ({
      name: "藏品" + i + ".png",
      kind: "image",
      group: "",
    }));
    const batch = await a("imports", {
      processing: {},
      request: password(),
      items,
    });
    const src = fixture();
    for (const id of batch.items)
      await a("imports/" + batch.id + "/items/" + id, src, "PUT");
    await a("imports/" + batch.id + "/commit", {});
    await publishedBatch(a, batch);
    const firstPage = await a("gallery?view=assets");
    await a("vault/lock", {});
    let requests = 0;
    page.on("request", (r) => {
      if (r.url().includes("/api/gallery?")) requests++;
    });
    await page.goto(s.base);
    await page.getByLabel("用户名", { exact: true }).fill(login.username);
    await page.getByLabel("密码", { exact: true }).fill(login.password);
    await page.getByRole("button", { name: "登录", exact: true }).click();
    await page.locator(".preview").first().waitFor();
    const read = () =>
      page.evaluate(() => performance.memory?.usedJSHeapSize ?? null);
    const memory = await read();
    const names = new Set();
    let max = 0;
    for (let y = 0; y < 23000 && names.size < 104; y += 480) {
      await page.evaluate((n) => window.scrollTo(0, n), y);
      await page.waitForTimeout(100);
      const mounted = await page
        .locator(".preview")
        .evaluateAll((nodes) => nodes.map((n) => n.getAttribute("aria-label")));
      max = Math.max(max, mounted.length);
      for (const name of mounted) names.add(name);
    }
    console.log(
      "wall",
      names.size,
      "peak nodes",
      max,
      "gallery calls",
      requests,
      "JS heap",
      memory,
      await read(),
    );
    expect(names.size).toBe(104);
    expect(max).toBeLessThan(50);
    const offset = await page.evaluate(() => scrollY);
    await page.reload();
    await expect
      .poll(() =>
        page.evaluate(() => ({
          y: Math.round(scrollY),
          saved: Math.round(history.state?.reading?.y ?? -1),
          error: document.querySelector('[role="alert"]')?.textContent ?? "",
        })),
      )
      .toEqual({ y: Math.round(offset), saved: Math.round(offset), error: "" });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.getByRole("button", { name: "全部媒体" }).click();
    await page.getByRole("button", { name: "连续阅读" }).click();
    await expect(page.locator(".reader article")).toHaveCount(48);
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await expect(page.locator(".reader article")).toHaveCount(96);
    await page
      .locator(".reader article")
      .nth(61)
      .evaluate((n) => n.scrollIntoView({ block: "center" }));
    const anchor = await page
      .locator(".reader article")
      .nth(61)
      .getAttribute("data-reading");
    await expect.poll(() => new URL(page.url()).hash).toBe("#at-" + anchor);
    await page.reload();
    await expect(page.locator("#read-" + anchor)).toBeInViewport();
    await page.goBack();
    await expect(page).toHaveURL(s.base + "/");
    await page.evaluate(() => window.scrollTo(0, 0));
    const menu = page.getByRole("button", { name: "更多操作" }).first();
    await menu.focus();
    await page.keyboard.press("Enter");
    await page.getByRole("menuitem", { name: "作品详情" }).click();
    const label = page.getByLabel("标签", { exact: true });
    await label.fill("山，海");
    await label.press("Enter");
    await expect(page.locator(".tag-chip")).toHaveCount(2);
    await page.getByRole("button", { name: "移除标签 山" }).click();
    await page.getByRole("button", { name: "确认移除" }).click();
    await expect(page.locator(".tag-chip")).toHaveCount(1);
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await page.getByRole("button", { name: "海", exact: true }).click();
    await expect(page.locator(".tile")).toHaveCount(1);
    await expect(page).toHaveURL(/filter=/);
    await page.reload();
    await expect(page.locator(".tile")).toHaveCount(1);
    await page.keyboard.press("Shift+Escape");
    await expect(page.getByText("画廊已隐藏")).toBeVisible();
    await expect(page.locator(".preview")).toHaveCount(0);
    // 直接打开一页的末项，灯箱仍可继续浏览下一页。
    await page.goto(s.base + "/media?media=" + firstPage.items.at(-1).id);
    const next = page.getByRole("button", { name: "下一个", exact: true });
    await expect(next).toBeEnabled();
    await next.click();
    await expect(page.locator(".viewer header small")).toHaveText("49 / 96");
  } finally {
    await s.close();
  }
});

test("按创作者导入同名作品、设置期号并浏览目录", async ({ page }) => {
  const s = await server(4496);
  const dir = await mkdtemp(join(tmpdir(), "yo-creators-"));
  const a = client(s.base),
    login = { username: "studio", password: password() };
  const button = (name) =>
    page.getByRole("button", { name, exact: true }).first();
  const field = (name) => page.getByLabel(name, { exact: true });
  try {
    await a("setup", { locale: "en-US", ...login, encrypted: false });
    await a("sessions", login);
    const png = fixture();
    for (const name of ["画室甲", "画室乙"]) {
      const folder = join(dir, name, "初春");
      await mkdir(folder, { recursive: true });
      for (const n of [1, 10, 2])
        await writeFile(join(folder, n + ".png"), png);
    }
    await page.goto(s.base + "/creators");
    await field("用户名").fill(login.username);
    await field("密码").fill(login.password);
    await button("登录").click();
    await button("导入").click();
    await page.locator("[webkitdirectory]").setInputFiles(dir);
    await expect(field("创作者")).toHaveCount(2);
    expect(
      (await page.locator(".credit-tag .truncate").allTextContents()).sort(),
    ).toEqual(["画室乙", "画室甲"]);
    let uploads = 0;
    await page.route("**/api/imports/*/items/*", async (route) => {
      uploads++;
      if (uploads === 3) return route.abort();
      return route.continue();
    });
    await button("导入 6 项").click();
    await expect(button("继续导入")).toBeEnabled();
    await button("继续导入").click();
    await expect(page.locator(".tile")).toHaveCount(2);
    expect(uploads).toBe(7);
    const authors = (await a("creators")).items;
    expect(authors.length).toBe(2);
    const author = authors.find((p) => p.name === "画室甲");
    const list = async () => (await a("gallery?creatorId=" + author.id)).items;
    const phase = (await list())[0];
    await expect
      .poll(async () =>
        (await a("collections/" + phase.id)).items.map((i) => i.title),
      )
      .toEqual(["1.png", "2.png", "10.png"]);
    await button("创作者").click();
    await expect(page.locator(".directory a")).toHaveCount(2);
    await shot(page, "creators");
    await page.locator(".directory a", { hasText: "画室甲" }).click();
    await expect(page.locator(".tile")).toHaveCount(1);
    await button("初春").click();
    await expect(page.locator(".reader img").first()).toBeVisible();
    await shot(page, "reader");
    await page.setViewportSize({ width: 375, height: 812 });
    await shot(page, "reader-mobile");
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(375);
    await button("编辑").click();
    await page.getByRole("button", { name: /作品集资料/ }).click();
    await expect(page.locator(".credit-tag")).toHaveText("画室甲");
    await field("期号（可选）").fill("1");
    await button("保存").click();
    await expect(page.locator(".byline")).toContainText("第 1 期");
    await page.locator(".byline a").click();
    await expect(page.locator(".tile")).toHaveCount(1);
    await button("新建作品集").click();
    await expect(page.locator(".credit-tag")).toHaveText("画室甲");
    await field("名称").fill("仲夏");
    await field("期号（可选）").fill("10");
    await button("保存").click();
    await expect(page.locator(".tile")).toHaveCount(2);
    await shot(page, "issues-mobile");
    expect((await list()).map((c) => c.issue)).toEqual([10, 1]);
    await button("编辑").click();
    await field("创作者名称").fill("工作室");
    await button("保存").click();
    await expect(page.locator("h1")).toHaveText("工作室");
    await page.reload();
    await expect(page.locator(".tile")).toHaveCount(2);
    expect(page.url()).toBe(s.base + "/creators/" + author.id);
    await a("creators/" + author.id, undefined, "DELETE", 409);
    for (let i = 11; i <= 60; i++)
      await a("collections", { title: "纪实", creator: "工作室", issue: i });
    const first = await a("gallery?creatorId=" + author.id);
    const last = await a(
      "gallery?creatorId=" +
        author.id +
        "&cursor=" +
        encodeURIComponent(first.nextCursor),
    );
    expect(first.items.length).toBe(48);
    expect(last.items.map((c) => c.issue)).toEqual([12, 11, 10, 1]);
  } finally {
    await s.close();
    await rm(dir, { recursive: true, force: true });
  }
});
