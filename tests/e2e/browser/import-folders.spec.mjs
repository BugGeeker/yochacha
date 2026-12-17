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
    await album.getByRole("button", { name: "编辑", exact: true }).click();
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
    await page
      .getByRole("option", { name: /跟随文件夹/ })
      .first()
      .click();
    await selectCategory(folders, "写真");
    await mode.click();
    await choose("不分组");
    await expect(category(folders)).toHaveCount(0);
    await mode.click();
    await page
      .getByRole("option", { name: /跟随文件夹/ })
      .first()
      .click();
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

test("任意子目录跟随父作品集，可单独导入和并回", async ({ page }) => {
  const s = await server(0),
    a = client(s.base);
  const dir = await mkdtemp(join(tmpdir(), "yo-parent-"));
  try {
    const login = { username: "curator", password: password() };
    await a("setup", { ...login, locale: "zh-CN", encrypted: false });
    await a("sessions", login);
    await page.request.post(s.base + "/api/sessions", {
      headers: { "x-yochacha": "1" },
      data: await loginBody(s.base, login),
    });
    const creator = "林岚",
      title = "NO.014 海岸与灯塔",
      root = join(dir, creator, title);
    await mkdir(join(root, "特报-集合"), { recursive: true });
    const img = fixture();
    for (let i = 1; i <= 31; i++) await writeFile(join(root, i + ".png"), img);
    await writeFile(join(root, "特报-集合", "1.mp4"), fixture(true));
    await page.setViewportSize({ width: 1100, height: 1050 });
    await page.goto(s.base);
    await page
      .getByRole("button", { name: "导入", exact: true })
      .first()
      .click();
    const dialog = page.getByRole("dialog"),
      folders = dialog.locator(".folder-preview"),
      rows = folders.locator("article");
    const capture = async (name) => {
      if (process.env.YO_LAYOUT)
        await dialog.screenshot({
          path: join(process.env.YO_LAYOUT, "parent-" + name + ".png"),
          animations: "disabled",
        });
    };
    await dialog.locator("[webkitdirectory]").setInputFiles(join(dir, creator));
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText(["图片 × 31 · 视频 × 1"]);
    await expect(
      dialog.getByRole("button", { name: "导入 32 项" }),
    ).toBeEnabled();
    await capture("closed");
    await rows.locator(".expand").click();
    await expect(rows.locator(".subfolder")).toContainText("特报-集合");
    await expect(rows.getByLabel("作品集名称")).toHaveCount(0);
    await capture("open");
    await page.setViewportSize({ width: 320, height: 650 });
    expect(
      await dialog
        .locator(".import-content")
        .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    ).toBe(true);
    await folders.getByRole("button", { name: "单独导入" }).click();
    await expect(rows).toHaveCount(2);
    const split = rows.filter({ hasText: "特报-集合" });
    await expect(split.locator(".expand")).toContainText("视频 × 1");
    await expect(split.locator(".expand")).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    await page.setViewportSize({ width: 1100, height: 1050 });
    await capture("split");
    await split.getByRole("button", { name: "并回父目录" }).click();
    await expect(rows).toHaveCount(1);
    await rows.getByRole("button", { name: "编辑", exact: true }).click();
    await expect(rows.getByLabel("作品集名称")).toHaveValue(title);
    await dialog.getByRole("button", { name: "导入 32 项" }).click();
    await expect(dialog).toHaveCount(0);
    await expect
      .poll(async () => (await a("collections")).items.length)
      .toBe(1);
    const [album] = (await a("collections")).items;
    expect(album).toMatchObject({ title, author: creator });
    await expect
      .poll(async () => (await a("collections/" + album.id)).items.length, {
        timeout: 30000,
      })
      .toBe(32);
  } finally {
    await s.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("单独导入的子目录即使与父集同名也保持独立", async ({ page }) => {
  const s = await server(0),
    a = client(s.base);
  const dir = await mkdtemp(join(tmpdir(), "yo-split-"));
  try {
    const login = { username: "curator", password: password() };
    await a("setup", { ...login, locale: "zh-CN", encrypted: false });
    await a("sessions", login);
    await page.request.post(s.base + "/api/sessions", {
      headers: { "x-yochacha": "1" },
      data: await loginBody(s.base, login),
    });
    const img = fixture();
    for (const name of ["图片", "特报-集合", "特报-集合/第一天"]) {
      const path = join(dir, "甲", "NO.014", name);
      await mkdir(path, { recursive: true });
      await writeFile(join(path, "01.png"), img);
    }
    await page.goto(s.base);
    await page
      .getByRole("button", { name: "导入", exact: true })
      .first()
      .click();
    const dialog = page.getByRole("dialog"),
      folders = dialog.locator(".folder-preview"),
      rows = folders.locator("article");
    await dialog.locator("[webkitdirectory]").setInputFiles(dir);
    await expect(rows).toHaveCount(1);
    await rows.locator(".expand").click();
    await rows
      .locator(".subfolder")
      .filter({ hasText: /^特报-集合\s/ })
      .getByRole("button")
      .click();
    await expect(rows).toHaveCount(2);
    const split = rows.filter({ hasText: "特报-集合" });
    await expect(split.locator(".expand")).toContainText("图片 × 2");
    await split.getByRole("button", { name: "编辑", exact: true }).click();
    await split.getByLabel("作品集名称").fill("NO.014");
    await expect(folders).toContainText("本批将新建 2 个作品集");
    await dialog.getByRole("button", { name: "导入 3 项" }).click();
    await expect(dialog).toHaveCount(0);
    await expect
      .poll(
        async () =>
          (await a("jobs?history=true&limit=500")).items.filter(
            (j) => j.state === "done",
          ).length,
        { timeout: 30000 },
      )
      .toBe(3);
    const albums = (await a("collections")).items;
    expect(albums.map((c) => c.title)).toEqual(["NO.014", "NO.014"]);
    const counts = await Promise.all(
      albums.map(async (c) => (await a("collections/" + c.id)).items.length),
    );
    expect(counts.sort()).toEqual([1, 2]);
  } finally {
    await s.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("资源包按姓名期号分集，系统设置可关闭标题精简", async ({ page }) => {
  const s = await server(0),
    a = client(s.base);
  const dir = await mkdtemp(join(tmpdir(), "yo-batch-"));
  try {
    const login = { username: "curator", password: password() };
    await a("setup", { ...login, locale: "zh-CN", encrypted: false });
    await a("sessions", login);
    await page.request.post(s.base + "/api/sessions", {
      headers: { "x-yochacha": "1" },
      data: await loginBody(s.base, login),
    });
    const batch = join(dir, "图包资源202611"),
      first = "王小米第13期 70P1V 2G",
      second = "陈圆圆第1期 [35 P]";
    await mkdir(join(batch, first, "花絮"), { recursive: true });
    await mkdir(join(batch, second), { recursive: true });
    const img = fixture();
    await writeFile(join(batch, "cover.png"), img);
    await writeFile(join(batch, first, "01.png"), img);
    await writeFile(join(batch, first, "花絮", "02.mp4"), fixture(true));
    await writeFile(join(batch, second, "01.png"), img);
    await page.setViewportSize({ width: 1100, height: 1050 });
    const dialog = page.getByRole("dialog");
    const folders = dialog.locator(".folder-preview");
    const preview = async () => {
      await page.goto(s.base);
      await page
        .getByRole("button", { name: "导入", exact: true })
        .first()
        .click();
      await dialog.locator("[webkitdirectory]").setInputFiles(batch);
      await expect(folders).toContainText("本批将新建 2 个作品集");
      await expect(folders.locator(".expand b")).toHaveText([
        "不分组",
        "陈圆圆第1期",
        "王小米第13期",
      ]);
    };
    await preview();
    if (process.env.YO_LAYOUT)
      await dialog.screenshot({
        path: join(process.env.YO_LAYOUT, "batch-import.png"),
        animations: "disabled",
      });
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
    const albums = (await a("collections")).items;
    expect(albums).toHaveLength(2);
    for (const [author, title, count] of [
      ["王小米", "王小米第13期", 2],
      ["陈圆圆", "陈圆圆第1期", 1],
    ]) {
      const album = albums.find((c) => c.author === author);
      expect(album).toMatchObject({ title });
      expect((await a("collections/" + album.id)).items).toHaveLength(count);
    }
    await page.goto(s.base + "/settings");
    const setting = page.getByLabel("导入时的作品集名称");
    await expect(setting).toHaveText("自动精简");
    if (process.env.YO_LAYOUT)
      await page
        .locator(".admin-page")
        .screenshot({
          path: join(process.env.YO_LAYOUT, "batch-settings.png"),
          animations: "disabled",
        });
    await setting.click();
    await page.getByRole("option", { name: "保留原名" }).click();
    await page.getByRole("button", { name: "保存设置" }).click();
    await expect(page.getByText("已保存", { exact: true })).toBeVisible();
    await page.reload();
    await expect(setting).toHaveText("保留原名");
    await page.goto(s.base);
    await page
      .getByRole("button", { name: "导入", exact: true })
      .first()
      .click();
    await dialog.locator("[webkitdirectory]").setInputFiles(batch);
    await expect(folders.locator(".expand b")).toHaveText([
      "不分组",
      second,
      first,
    ]);
    await expect(folders).toContainText("本批将新建 2 个作品集");
  } finally {
    await s.close();
    await rm(dir, { recursive: true, force: true });
  }
});
