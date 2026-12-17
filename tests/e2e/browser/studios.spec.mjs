import { test, expect } from "@playwright/test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  loginBody,
  server,
  client,
  password,
  fixture,
} from "../support/api.mjs";

test("跨厂牌同名目录分开入库，创作者全览与厂牌筛选共享同一套作品", async ({
  page,
}) => {
  const s = await server(0);
  const a = client(s.base);
  const dir = await mkdtemp(join(tmpdir(), "yo-studios-"));
  const button = (name) =>
    page.getByRole("button", { name, exact: true }).first();
  const tiles = page.locator(".tile");
  const title = "Vol.012 海岸";
  try {
    const login = { username: "curator", password: password() };
    await a("setup", { locale: "zh-CN", ...login, encrypted: false });
    await a("sessions", login);
    await page.request.post(s.base + "/api/sessions", {
      headers: { "x-yochacha": "1" },
      data: await loginBody(s.base, login),
    });
    await a("collections", { title: "日常", creator: "梨霜儿" });
    const img = fixture();
    for (const studio of ["秀人", "另一厂牌"]) {
      const path = join(dir, studio, "梨霜儿", title);
      await mkdir(path, { recursive: true });
      await writeFile(join(path, "1.png"), img);
    }
    await page.goto(s.base + "/creators");
    await expect(page.locator(".directory a")).toHaveCount(1);
    await expect(button("按厂牌")).toHaveCount(0);
    await button("导入").click();
    const dialog = page.getByRole("dialog");
    await dialog.locator("[webkitdirectory]").setInputFiles(dir);
    await expect(dialog).toContainText("将合并 2 个目录");
    await button("厂牌与期号").click();
    await dialog.getByRole("checkbox", { name: /按目录识别厂牌/ }).check();
    await expect(dialog).toContainText("本批将新建 2 个作品集");
    await expect(
      dialog.locator("article").first().getByLabel("期号", { exact: true }),
    ).toHaveValue("12");
    await page.setViewportSize({ width: 360, height: 760 });
    expect(await dialog.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(
      true,
    );
    await button("导入 2 项").click();
    await expect(dialog).toHaveCount(0);
    await expect(tiles).toHaveCount(3);
    await page.goto(s.base + "/creators");
    await button("按厂牌").click();
    await expect(page.locator(".directory a")).toHaveCount(2);
    await page.locator(".directory a", { hasText: "秀人" }).click();
    await expect(page.locator(".directory a")).toHaveCount(1);
    await page.locator(".directory a", { hasText: "梨霜儿" }).click();
    await expect(tiles).toHaveCount(1);
    await expect(tiles).toContainText("第 12 期");
    await page.reload();
    await expect(tiles).toHaveCount(1);
    await page.locator(".studio-bar .scope").click();
    await expect(tiles).toHaveCount(3);
    await button("筛选").click();
    await page.getByLabel("厂牌", { exact: true }).click();
    await page
      .getByRole("option", { name: "未指定厂牌", exact: true })
      .click();
    await expect(tiles).toHaveCount(1);
    await expect(tiles).toContainText("日常");
    await page.getByLabel("厂牌", { exact: true }).click();
    await page.getByRole("option", { name: "秀人", exact: true }).click();
    await expect(tiles).toContainText(title);
    await button(title).click();
    await expect(page.locator(".byline")).toContainText("秀人");
    await button("返回").click();
    await expect(tiles).toHaveCount(1);
    await expect(tiles).toContainText("秀人");
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(360);
    await page.setViewportSize({ width: 1250, height: 840 });
    await button(title).click();
    await button("编辑").click();
    const field = page.getByLabel("厂牌（可选）", { exact: true });
    await expect(field).toHaveValue("秀人");
    await field.fill("");
    await page.keyboard.press("Escape");
    await button("保存").click();
    await expect(page.locator(".byline")).not.toContainText("秀人");
    await expect(page.locator(".byline")).toContainText("第 12 期");
    expect((await a("creators")).items).toHaveLength(1);
    expect((await a("gallery?unassignedStudio=true")).items).toHaveLength(2);
  } finally {
    await s.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("从更多资料创建厂牌、同号提示、改名和按期号筛选", async ({ page }) => {
  const s = await server(0);
  const a = client(s.base);
  const button = (name) =>
    page.getByRole("button", { name, exact: true }).first();
  const field = (name) => page.getByLabel(name, { exact: true });
  try {
    const login = { username: "owner", password: password() };
    await a("setup", { locale: "zh-CN", ...login, encrypted: false });
    await page.request.post(s.base + "/api/sessions", {
      headers: { "x-yochacha": "1" },
      data: await loginBody(s.base, login),
    });
    await page.goto(s.base);
    await button("新建作品集").click();
    await field("名称").fill("首期");
    await field("期号（可选）").fill("1");
    await page.locator(".studio-details summary").click();
    await field("厂牌（可选）").fill("老名字");
    await field("厂牌（可选）").press("Enter");
    await button("保存").click();
    await page.locator(".credit a", { hasText: "老名字" }).click();
    await button("编辑厂牌").click();
    await field("厂牌名称").fill("新名字");
    await button("保存").click();
    await expect(page.locator("h1")).toHaveText("新名字");
    await button("全部作品集").click();
    await button("新建作品集").click();
    await expect(field("厂牌（可选）")).toHaveValue("新名字");
    await field("名称").fill("次期");
    await field("期号（可选）").fill("1");
    await expect(page.getByText(/已有相同期号/)).toBeVisible();
    await field("期号（可选）").fill("2");
    await button("保存").click();
    const tiles = page.locator(".tile");
    await expect(tiles).toHaveCount(2);
    await button("筛选").click();
    // Changing studio before the debounce fires should preserve the issue.
    await field("期号").fill("1");
    await field("厂牌").click();
    await page
      .getByRole("option", { name: "全部厂牌", exact: true })
      .click();
    await expect(page).not.toHaveURL(/studio=/);
    await expect(field("期号")).toHaveValue("1", { timeout: 2000 });
    await expect(tiles).toHaveCount(1);
    await page.reload();
    await expect(tiles).toHaveCount(1);
    await expect(tiles).toContainText("首期");
    await expect(tiles).toContainText("新名字");
    await button("筛选").click();
    await field("厂牌").click();
    await page
      .getByRole("option", { name: "未指定厂牌", exact: true })
      .click();
    await expect(tiles).toHaveCount(0);
    await button("清空").click();
    await expect(tiles).toHaveCount(2);
    await expect(field("期号")).toHaveValue("");
    await expect(field("厂牌")).toContainText("全部厂牌");
  } finally {
    await s.close();
  }
});

test("头像和背景图仅在保存后生效，裁剪、目录布局与跨厂牌资料在刷新后保留", async ({
  page,
}) => {
  const s = await server(0),
    a = client(s.base);
  const button = (name) =>
    page.getByRole("button", { name, exact: true }).first();
  const field = (name) => page.getByLabel(name, { exact: true }).first();
  const dialog = page.getByRole("dialog");
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const input = {
    name: "sample.png",
    mimeType: "image/png",
    buffer: fixture(),
  };
  const pick = async (label) => {
    const choose = page.waitForEvent("filechooser");
    await button(label).click();
    await (await choose).setFiles(input);
    await expect(button("完成")).toBeEnabled();
  };
  const loaded = async (locator) =>
    expect
      .poll(() => locator.evaluate((img) => img.naturalWidth))
      .toBeGreaterThan(0);
  try {
    const login = { username: "curator", password: password() };
    await a("setup", { locale: "zh-CN", ...login, encrypted: false });
    await a("sessions", login);
    await page.request.post(s.base + "/api/sessions", {
      headers: { "x-yochacha": "1" },
      data: await loginBody(s.base, login),
    });
    const creator = "梨霜儿";
    await a("collections", {
      title: "海岸",
      creator,
      studio: "秀人",
      issue: 1,
    });
    await a("collections", {
      title: "晚风",
      creator,
      studio: "浮光",
      issue: 2,
    });
    await page.goto(s.base + "/creators");
    const entry = page.locator(".directory a", { hasText: creator });
    await expect(entry).toBeVisible();
    // Return while the profile request is still in flight.
    const pending = Promise.withResolvers();
    await page.route("**/api/creators", pending.resolve, { times: 1 });
    await entry.click();
    const request = await pending.promise;
    await page.goBack();
    await expect(entry).toBeVisible();
    await request.continue();
    // Saving the profile before its first collection page arrives must still refresh the header.
    const gallery = Promise.withResolvers();
    await page.route(/\/api\/gallery\?/, gallery.resolve, { times: 1 });
    await entry.click();
    const firstPage = await gallery.promise;
    await button("编辑").click();
    await pick("上传头像");
    await field("缩放").fill("150");
    await page.locator(".crop").press("ArrowRight");
    await button("完成").click();
    await pick("上传背景");
    const ratio = () =>
      page.locator(".crop").evaluate((el) => el.clientWidth / el.clientHeight);
    await expect(button("桌面端")).toHaveAttribute("aria-pressed", "true");
    await expect.poll(ratio).toBeCloseTo(4.3, 1);
    await button("手机端").click();
    await expect.poll(ratio).toBeCloseTo(2.2, 1);
    await field("缩放").fill("125");
    await button("桌面端").click();
    await expect(field("缩放")).toHaveValue("125");
    await button("完成").click();
    await button("保存").click();
    await expect(dialog).toHaveCount(0);
    await firstPage.continue();
    const banner = page.locator(".profile-heading");
    await loaded(banner.locator(".profile-avatar img"));
    await loaded(banner.locator(".background"));
    await expect(banner).toContainText("2 个厂牌");
    await page.reload();
    await loaded(banner.locator(".background"));
    const person = (await a("creators")).items[0];
    expect(person.profile.avatar.zoom).toBe(150);
    expect(person.profile.avatar.x).toBe(47);
    expect(person.profile.background.zoom).toBe(125);
    await page.goto(s.base + "/creators");
    await expect(page.locator(".directory .profile-avatar img")).toHaveCount(1);
    await expect(page.locator(".backdrop-photo")).toHaveCount(0);
    await button("背景卡片").click();
    await page.reload();
    await loaded(page.locator(".backdrop-photo"));
    await button("按厂牌").click();
    await expect(button("紧凑列表")).toHaveAttribute("aria-pressed", "true");
    await page.locator(".directory a", { hasText: "秀人" }).click();
    await button("编辑厂牌").click();
    await pick("上传背景");
    await button("完成").click();
    await button("保存").click();
    await loaded(banner.locator(".background"));
    await page.goto(s.base + "/creators?by=studio");
    await expect(button("背景卡片")).toHaveAttribute("aria-pressed", "true");
    await button("紧凑列表").click();
    await page.reload();
    await expect(button("紧凑列表")).toHaveAttribute("aria-pressed", "true");
    await page.locator(".directory a", { hasText: "秀人" }).click();
    await expect(banner).toContainText("秀人");
    for (const width of [320, 390, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 740 });
      const controls = await page
        .locator(".studio-bar button, .profile-edit")
        .evaluateAll((nodes) =>
          nodes.map((n) => n.getBoundingClientRect().toJSON()),
        );
      expect(controls).toHaveLength(5);
      const edit = page.locator(".profile-edit");
      const glyph = await edit.locator("span").boundingBox();
      expect(glyph.width).toBeLessThanOrEqual(width <= 640 ? 30 : 32);
      expect(glyph.width).toBe(glyph.height);
      expect(controls[0].width).toBe(44);
      expect(controls[0].height).toBe(44);
      const minimum = width <= 768 ? 44 : 34;
      expect(
        controls.every((r) => r.width >= minimum && r.height >= minimum),
      ).toBe(true);
      expect(new Set(controls.slice(1).map((r) => r.y)).size).toBe(1);
    }
    await page.locator(".directory a", { hasText: creator }).click();
    await expect(banner).toContainText("共 2 个作品集");
    await expect(page.locator(".studio-bar h2 small")).toHaveText("1");
    await loaded(banner.locator(".profile-avatar img"));
    await page.setViewportSize({ width: 320, height: 568 });
    await button("编辑").click();
    const actions = dialog.locator(".profile-actions");
    await expect(actions).toBeVisible();
    const clear = await button("移除背景图").boundingBox();
    expect(clear.y + clear.height).toBeLessThanOrEqual(
      (await actions.boundingBox()).y,
    );
    await button("移除头像").click();
    await button("取消").click();
    await button("放弃修改").click();
    await expect(dialog).toHaveCount(0);
    await loaded(banner.locator(".profile-avatar img"));
    await button("编辑").click();
    await button("调整位置").click();
    await button("重置").click();
    await button("完成").click();
    expect(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth)).toBe(
      true,
    );
    await button("移除头像").click();
    await button("移除背景图").click();
    await button("保存").click();
    await expect(banner.locator(".profile-avatar")).toHaveText("梨");
    await expect(banner.locator(".background")).toHaveCount(0);
    await expect(page.locator(".tile")).toHaveCount(1);
    await page.locator(".studio-bar .scope").click();
    await expect(page.locator(".tile")).toHaveCount(2);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(320);
    expect(errors).toEqual([]);
  } finally {
    await s.close();
  }
});
