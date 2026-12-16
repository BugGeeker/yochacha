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
    await page.locator(".studio-bar button").click();
    await expect(tiles).toHaveCount(3);
    await button("筛选").click();
    await page
      .getByLabel("厂牌", { exact: true })
      .selectOption({ label: "未指定厂牌" });
    await expect(tiles).toHaveCount(1);
    await expect(tiles).toContainText("日常");
    await page
      .getByLabel("厂牌", { exact: true })
      .selectOption({ label: "秀人" });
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
    await field("厂牌").selectOption({ label: "全部厂牌" });
    await expect(page).not.toHaveURL(/studio=/);
    await expect(field("期号")).toHaveValue("1", { timeout: 2000 });
    await expect(tiles).toHaveCount(1);
    await page.reload();
    await expect(tiles).toHaveCount(1);
    await expect(tiles).toContainText("首期");
    await expect(tiles).toContainText("新名字");
    await button("筛选").click();
    await field("厂牌").selectOption({ label: "未指定厂牌" });
    await expect(tiles).toHaveCount(0);
    await button("清空").click();
    await expect(tiles).toHaveCount(2);
    await expect(field("期号")).toHaveValue("");
    await expect(field("厂牌")).toHaveValue("");
  } finally {
    await s.close();
  }
});
