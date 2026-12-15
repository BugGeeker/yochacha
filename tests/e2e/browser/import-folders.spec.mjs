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
    await expect(album.getByLabel("创作者", { exact: true })).toHaveValue(
      "林岚",
    );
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
