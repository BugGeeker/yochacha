import { test, expect } from "@playwright/test";
import { pdf } from "../support/pdf.mjs";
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

test("两种文件夹结构混合导入、静默分组预览和实际提交一致", async ({ page }) => {
  const s = await server(4547),
    a = client(s.base),
    dir = await mkdtemp(join(tmpdir(), "yo-folders-"));
  try {
    const login = { username: "curator", password: password() };
    await a("setup", { locale: "en-US", ...login, encrypted: false });
    await a("sessions", login);
    await page.request.post(s.base + "/api/sessions", {
      headers: { "x-yochacha": "1" },
      data: await loginBody(s.base, login),
    });
    const img = fixture(),
      video = fixture(true);
    async function put(folder, name, data = img) {
      await mkdir(join(dir, folder), { recursive: true });
      await writeFile(join(dir, folder, name), data);
    }
    await put("[林岚]海岸", "cover.png");
    await put("[林岚]海岸/图包", "1.png");
    await put("[林岚]海岸/视频", "2.mp4", video);
    await put("[林岚]海岸", "link.url", "not a media file");
    await put("图库/乙/01 花园", "1.png");
    await page.goto(s.base);
    await page
      .getByRole("button", { name: "导入", exact: true })
      .first()
      .click();
    const dialog = page.getByRole("dialog"),
      folders = dialog.locator(".folder-preview");
    const layout = dialog.getByLabel("目录结构");
    await dialog.locator("[webkitdirectory]").setInputFiles(dir);
    await expect(folders.locator("article")).toHaveCount(2);
    const album = folders.locator("article").filter({ hasText: "林岚" });
    await expect(album.locator(".credit-tag")).toHaveText("林岚");
    await album.getByLabel("作品集名称").fill("海岸 · 春");
    await expect(layout).toHaveCount(0);
    await expect(folders).not.toContainText(/sjhs_format|normal|自动识别/);
    await put("[丙]山谷/图包", "1.png");
    await put("[丙]山谷/视频", "1.mp4", video);
    await dialog
      .locator("[webkitdirectory]")
      .setInputFiles(join(dir, "[丙]山谷"));
    await expect(folders.locator("article")).toHaveCount(3);
    await folders
      .locator("article")
      .filter({ hasText: "山谷" })
      .getByLabel("从列表移除")
      .click();
    await expect(folders.locator("article")).toHaveCount(2);
    await expect(album.getByLabel("作品集名称")).toHaveValue("海岸 · 春");
    await page.setViewportSize({ width: 320, height: 700 });
    expect(
      await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    await dialog.getByRole("button", { name: "导入 4 项" }).click();
    await expect(dialog).toHaveCount(0);
    await expect
      .poll(
        async () =>
          (await a("jobs?history=true&limit=500")).items.filter(
            (j) => j.state === "done",
          ).length,
        { timeout: 30000 },
      )
      .toBe(4);
    const collections = (await a("collections")).items;
    expect(collections).toHaveLength(2);
    for (const [title, author, n] of [
      ["海岸 · 春", "林岚", 3],
      ["01 花园", "乙", 1],
    ]) {
      const album = collections.find((c) => c.title === title);
      expect(album.author).toBe(author);
      expect((await a("collections/" + album.id)).items).toHaveLength(n);
    }
  } finally {
    await s.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("混合导入和作品集编辑只在含 PDF 时显示藏品类别", async ({ page }) => {
  const s = await server(0),
    a = client(s.base);
  const dir = await mkdtemp(join(tmpdir(), "yo-media-types-"));
  const login = { username: "editor", password: password() };
  const category = (el) => el.getByLabel("藏品类别", { exact: true });
  try {
    await a("setup", { ...login, locale: "zh-CN", encrypted: false });
    await a("sessions", login);
    await page.request.post(s.base + "/api/sessions", {
      headers: { "x-yochacha": "1" },
      data: await loginBody(s.base, login),
    });
    await writeFile(join(dir, "book.pdf"), pdf(2));
    await writeFile(join(dir, "cover.png"), fixture());
    await page.goto(s.base);
    await page
      .getByRole("button", { name: "导入", exact: true })
      .first()
      .click();
    const dlg = page.getByRole("dialog"),
      folders = dlg.locator(".folder-preview"),
      draft = dlg.locator(".draft");
    const choose = (name) =>
      page.getByRole("option", { name, exact: true }).first().click();
    const selectCategory = async (el, name) => {
      await category(el).click();
      await choose(name);
    };
    await dlg.locator("[webkitdirectory]").setInputFiles(dir);
    await dlg.locator("details summary").first().click();
    await expect(category(folders)).toHaveCount(0);
    await expect(category(draft)).toBeVisible();
    const mode = draft.getByLabel("分组方式");
    await mode.click();
    await page.getByRole("option", { name: /跟随文件夹/ }).first().click();
    await selectCategory(folders, "写真");
    await mode.click();
    await choose("不分组");
    await expect(category(folders)).toHaveCount(0);
    await mode.click();
    await page.getByRole("option", { name: /跟随文件夹/ }).first().click();
    await expect(category(folders)).toContainText("未分类");
    await folders.getByRole("button", { name: "自定义类别" }).click();
    await folders.getByLabel("类别名称").fill("油画");
    await folders.getByRole("button", { name: "创建", exact: true }).click();
    await expect(category(folders)).toContainText("油画");
    await selectCategory(folders, "漫画");
    await dlg.getByRole("button", { name: "导入 2 项" }).click();
    await expect(dlg).toHaveCount(0);
    await expect
      .poll(async () => (await a("collections")).items.length)
      .toBe(1);
    const [album] = (await a("collections")).items;
    expect(album.category).toBe("comic");
    await page.goto(s.base + "/collections/" + album.id + "/edit");
    await expect(category(page.locator(".properties"))).toContainText("漫画");
    const plain = await a("collections", {
      title: "旧相册",
      category: "photo",
    });
    await page.goto(s.base + "/collections/" + plain.id + "/edit");
    await page.getByLabel("名称", { exact: true }).fill("保留旧分类");
    await expect(category(page.locator(".properties"))).toHaveCount(0);
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect
      .poll(async () => (await a("collections/" + plain.id)).title)
      .toBe("保留旧分类");
    expect((await a("collections/" + plain.id)).category).toBe("photo");
  } finally {
    await s.close();
    await rm(dir, { recursive: true, force: true });
  }
});
