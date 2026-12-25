import { test, expect } from "@playwright/test";
import {
  client,
  fixture,
  loginBody,
  password,
  server,
} from "../support/api.mjs";

async function setup(page, base) {
  const api = client(base);
  const login = { username: "owner", password: password() };
  await api("setup", { locale: "zh-CN", ...login, encrypted: false });
  await api("sessions", login);
  await page.request.post(base + "/api/sessions", {
    headers: { "x-yochacha": "1" },
    data: await loginBody(base, login),
  });
  return api;
}
test("撤销共享、删除类别和放弃草稿只在确认后生效", async ({ page }) => {
  const s = await server(0);
  const review = page.getByRole("alertdialog");
  const button = (name, root = page) =>
    root.getByRole("button", { name, exact: true });
  page.setDefaultTimeout(7000);
  try {
    const api = await setup(page, s.base);
    const other = client(s.base);
    const guest = { username: "guest", password: password() };
    await api("admin/users", guest);
    await other("sessions", guest);
    await other("me/password", { password: password() });
    const category = await api("categories", {
      name: "人像摄影",
      presentation: "book",
    });
    const album = await api("collections", {
      title: "旅行相册",
      category: category.id,
    });
    const path = "collections/" + album.id + "/shares";
    await api(path, { username: guest.username });
    await page.goto(s.base);
    await button("更多操作").first().click();
    await page.getByRole("menuitem", { name: "共享作品集" }).click();
    const share = page.getByRole("dialog", { name: "共享作品集" });
    await button("撤销共享", share).click();
    await expect(review).toHaveAccessibleDescription(/旅行相册.*guest/);
    await page.keyboard.press("Escape");
    await expect(review).toHaveCount(0);
    expect((await api(path)).items).toHaveLength(1);
    await button("撤销共享", share).click();
    await button("撤销共享", review).click();
    await expect(review).toHaveCount(0);
    expect((await api(path)).items).toHaveLength(0);
    await page.goto(s.base);
    await button("筛选").first().click();
    await page.getByLabel("藏品类别", { exact: true }).click();
    await page.getByRole("option", { name: "人像摄影" }).click();
    await button("删除类别").click();
    await expect(review).toContainText("人像摄影");
    await button("取消", review).click();
    expect(await api("categories")).toHaveLength(1);
    await button("删除类别").click();
    await button("删除类别", review).click();
    await expect(review).toHaveCount(0);
    expect(await api("categories")).toHaveLength(0);
    expect((await api("collections")).items).toHaveLength(1);
    await page.goto(s.base);
    await button("新建作品集").first().click();
    const input = page.getByLabel("名称", { exact: true });
    await input.fill("未保存的名称");
    await page.keyboard.press("Escape");
    await expect(review).toContainText("未保存的名称");
    await button("取消", review).click();
    await expect(input).toHaveValue("未保存的名称");
    await button("关闭", page.getByRole("dialog")).click();
    await button("放弃更改", review).click();
    await expect(input).toHaveCount(0);
    expect((await api("collections")).items).toHaveLength(1);
  } finally {
    await s.close();
  }
});
test("旧库密码独立，停止备份前复核任务状态", async ({ page }) => {
  const s = await server(0);
  const review = page.getByRole("alertdialog");
  const button = (name, root = page) =>
    root.getByRole("button", { name, exact: true });
  page.setDefaultTimeout(7000);
  try {
    await setup(page, s.base);
    let phase = "packing";
    let stopped = 0;
    const id = "01234567-1234-1234-1234-123456789012";
    await page.route("**/api/admin/backups", (route) =>
      route.fulfill({
        json: {
          items: [
            {
              id,
              kind: "browser",
              phase,
              total: 200,
              done: 100,
              updated: 1700000000,
              error: null,
            },
          ],
          libraries: [{ id, created: 1700000000 }],
          archives: [],
        },
      }),
    );
    await page.route("**/api/admin/backups/*/stop", (route) => {
      stopped++;
      return route.fulfill({ json: {} });
    });
    await page.goto(s.base + "/settings");
    await button("备份与恢复").click();
    const field = page.getByLabel("当前管理员密码", { exact: true }).first();
    await field.fill("other-password");
    await button("删除旧库").click();
    const passwordField = review.getByLabel("当前管理员密码");
    await expect(passwordField).toHaveValue("");
    await expect(button("确认永久删除此旧库", review)).toBeDisabled();
    await passwordField.fill("library-password");
    await page.keyboard.press("Escape");
    await expect(field).toHaveValue("other-password");
    await button("删除旧库").click();
    await expect(passwordField).toHaveValue("");
    await button("取消", review).click();
    await button("停止备份").click();
    await expect(button("停止备份", review)).toBeEnabled();
    phase = "ready";
    await expect(button("停止备份", review)).toBeDisabled();
    await expect(review.getByRole("alert")).toContainText("重新确认");
    await button("取消", review).click();
    expect(stopped).toBe(0);
  } finally {
    await s.close();
  }
});

test("导入中断后可以返回，确认放弃失败时允许重试", async ({ page }) => {
  const s = await server(0);
  const review = page.getByRole("alertdialog");
  const panel = page.getByRole("dialog", { name: "导入作品" });
  const button = (name, root = page) =>
    root.getByRole("button", { name, exact: true });
  page.setDefaultTimeout(7000);
  try {
    await setup(page, s.base);
    await page.route("**/api/imports/*/items/*", (route) =>
      route.fulfill({ status: 409, json: { message: "上传失败" } }),
    );
    let attempts = 0;
    await page.route("**/api/imports/*", (route) => {
      if (route.request().method() === "DELETE" && ++attempts === 1)
        return route.fulfill({ status: 409, json: { message: "操作失败" } });
      return route.continue();
    });
    await page.goto(s.base);
    await button("导入").first().click();
    await panel
      .locator("input[type=file]:not([webkitdirectory])")
      .setInputFiles({
        name: "未提交.png",
        mimeType: "image/png",
        buffer: fixture(),
      });
    await button("导入 1 项", panel).click();
    await expect(button("继续导入", panel)).toBeEnabled();
    await button("取消导入", panel).click();
    await expect(review).toContainText("未提交.png");
    await button("返回", review).click();
    expect(attempts).toBe(0);
    await expect(panel.getByRole("alert")).toBeVisible();
    await button("关闭", panel).click();
    await button("取消导入", review).click();
    await expect(review.getByRole("alert")).toBeVisible();
    await button("取消导入", review).click();
    await expect(review).toHaveCount(0);
    await expect(panel).toHaveCount(0);
    expect(attempts).toBe(2);
  } finally {
    await s.close();
  }
});

test("窄屏提交中防止误关，失败提示留在弹窗内并保留输入", async ({ page }) => {
  const s = await server(0);
  const hold = Promise.withResolvers();
  try {
    await setup(page, s.base);
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto(s.base + "/settings");
    await page.getByRole("button", { name: "成员管理" }).click();
    await page.getByRole("button", { name: "创建账号" }).click();
    const dialog = page.getByRole("dialog", { name: "创建账号" });
    const name = dialog.getByLabel("新用户名", { exact: true });
    const pass = dialog.getByLabel("初始密码", { exact: true });
    await name.fill("guest");
    await pass.fill("test");
    await page.route("**/api/admin/users", async (route) => {
      await hold.promise;
      await route.fulfill({ status: 409, json: { message: "已有相同记录" } });
    });
    await dialog.getByRole("button", { name: "创建账号" }).click();
    const cancel = dialog.getByRole("button", { name: "取消" });
    await expect(cancel).toBeDisabled();
    await expect(dialog.getByRole("button", { name: "关闭" })).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeVisible();
    hold.resolve();
    await expect(dialog.getByRole("alert")).toBeVisible();
    await expect(dialog.getByRole("alert")).toHaveText("该用户名已被使用");
    await expect(dialog.getByRole("alert")).toBeFocused();
    await expect(name).toHaveValue("guest");
    await expect(pass).toHaveValue("test");
    expect(
      await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    await cancel.click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("alert")).toHaveCount(0);
  } finally {
    hold.resolve();
    await s.close();
  }
});

test("保存设置的反馈紧邻保存按钮，重试成功时清除错误", async ({ page }) => {
  const s = await server(0);
  try {
    await setup(page, s.base);
    await page.goto(s.base + "/settings");
    const row = page.locator(".save-row");
    const save = row.getByRole("button", { name: "保存设置" });
    await page.route(
      "**/api/admin/settings",
      (route) =>
        route.fulfill({
          status: 503,
          json: { message: "连接中断，请检查服务后重试" },
        }),
      { times: 1 },
    );
    await save.click();
    const problem = row.getByRole("alert");
    await expect(problem).toContainText("连接中断");
    const left = await problem.boundingBox();
    const right = await save.boundingBox();
    expect(right.x - left.x - left.width).toBeLessThan(24);
    await page.setViewportSize({ width: 320, height: 640 });
    expect(await row.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
    await save.click();
    await expect(row.getByRole("status")).toHaveText("已保存");
    await expect(problem).toHaveCount(0);
  } finally {
    await s.close();
  }
});
