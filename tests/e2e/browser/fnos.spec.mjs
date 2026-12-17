import { pdf } from "../support/pdf.mjs";
import { test, expect } from "@playwright/test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, basename } from "node:path";
import {
  loginBody,
  server,
  client,
  password,
  fixture,
} from "../support/api.mjs";

test("FPK 成员开关、未授权提示、跨目录混选和后台任务", async ({ page }) => {
  const root = await mkdtemp(join(tmpdir(), "yo-picker-"));
  const original = process.env;
  process.env = {
    ...original,
    TRIM_APPDEST: root,
    YOCHACHA_FPK: "1",
    TRIM_API_TOKEN: "",
    TRIM_DATA_ACCESSIBLE_PATHS: "",
  };
  const s = await server(0);
  const login = { username: "curator", password: password() };
  const a = client(s.base);
  const button = (name) =>
    page.getByRole("button", { name, exact: true }).first();
  const signIn = async () => {
    await page.request.post(s.base + "/api/sessions", {
      headers: { "x-yochacha": "1" },
      data: await loginBody(s.base, login),
    });
    await page.goto(s.base);
  };
  try {
    await a("setup", { ...login, encrypted: false, locale: "zh-CN" });
    await a("sessions", login);
    await a("admin/users", { username: "guest", password: password() });
    await signIn();
    await page.goto(s.base + "/settings");
    await button("成员管理").click();
    const access = page.getByRole("checkbox", { name: "允许从 fnOS 导入" });
    await expect(access).not.toBeChecked();
    await access.click();
    await expect(access).toBeChecked();
    await access.click();
    await expect(
      page.getByRole("dialog", { name: "关闭 fnOS 导入权限" }),
    ).toBeVisible();
    await button("取消").click();
    await expect(access).toBeChecked();
    await expect
      .poll(
        async () =>
          (await a("admin/users")).items.find((u) => !u.admin).fnosImport,
      )
      .toBe(true);
    await access.click();
    await button("确认关闭").click();
    await expect(access).not.toBeChecked();
    await page.goto(s.base);
    await button("导入").click();
    await button("从 fnOS 导入").click();
    await expect(page.getByText("暂无已授权目录")).toBeVisible();
    await expect(page.getByText(/请在 fnOS 应用设置/)).toBeVisible();
    await page.goto("about:blank");
    const img = fixture();
    await mkdir(join(root, "[青]春"));
    await writeFile(join(root, "[青]春", "01.png"), img);
    await mkdir(join(root, "[青]春", "特报-集合"));
    await writeFile(join(root, "[青]春", "特报-集合", "02.png"), img);
    await writeFile(join(root, "cover.png"), img);
    await writeFile(join(root, "Book 01.pdf"), pdf(1));
    await writeFile(join(root, "Book 02.pdf"), pdf(1));
    process.env.TRIM_DATA_ACCESSIBLE_PATHS = root;
    await s.restart();
    await signIn();
    await button("导入").click();
    await button("从 fnOS 导入").click();
    await button(basename(root)).click();
    await page.setViewportSize({ width: 375, height: 740 });
    await page.getByRole("checkbox", { name: "[青]春" }).check();
    await button("[青]春").click();
    await page.getByRole("checkbox", { name: "01.png" }).check();
    await button(basename(root)).click();
    await page.getByRole("checkbox", { name: "cover.png" }).check();
    await expect(page.getByText(/已选 3 项/)).toBeVisible();
    for (const name of ["Book 01.pdf", "Book 02.pdf"])
      await page.getByRole("checkbox", { name }).check();
    await expect(page.locator(".picker")).toBeVisible();
    expect(
      await page
        .locator(".picker")
        .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    ).toBe(true);
    for (const [width, height] of [
      [320, 590],
      [812, 375],
      [768, 1024],
    ]) {
      await page.setViewportSize({ width, height });
      await expect(button("确认选择")).toBeInViewport({ ratio: 1 });
      expect(
        await page
          .locator(".picker")
          .evaluate(
            (el) =>
              el.scrollWidth <= el.clientWidth + 1 &&
              el.closest(".modal").scrollHeight <=
                el.closest(".modal").clientHeight + 1,
          ),
      ).toBe(true);
    }
    await page.setViewportSize({ width: 375, height: 740 });
    await button("确认选择").click();
    const book = page.locator("details").filter({ hasText: "Book" });
    await book.locator("summary").click();
    await book.getByLabel("作品集名称").fill("Edited");
    await book.getByRole("button", { name: "移除" }).last().click();
    await expect(button("导入 4 项")).toBeEnabled({ timeout: 3000 });
    await expect(book.getByLabel("作品集名称")).toHaveValue("Edited");
    await button("导入 4 项").click();
    await expect(page.getByRole("dialog", { name: "导入作品" })).toHaveCount(0);
    await page.setViewportSize({ width: 1200, height: 840 });
    await button("处理任务").click();
    await expect(page.getByText("所有任务已完成")).toBeVisible();
    await button("历史记录").click();
    await expect(page.locator(".nas")).toContainText("已提交");
    const spring = (await a("collections")).items.find((c) => c.title === "春");
    expect(spring.author).toBe("青");
    expect((await a("collections/" + spring.id)).items).toHaveLength(2);
    const books = (await a("gallery?view=assets&format=pdf")).items;
    expect(books.map((v) => v.title)).toEqual(["Book 01"]);
    expect((await a("collections")).items.map((v) => v.title)).toContain(
      "Edited",
    );
  } finally {
    process.env = original;
    await s.close();
    await rm(root, { recursive: true, force: true });
  }
});
