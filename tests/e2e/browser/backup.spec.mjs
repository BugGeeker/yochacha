import { test, expect } from "@playwright/test";
import {
  server,
  client,
  password,
  fixture,
  importFile,
} from "../support/api.mjs";
import { join } from "node:path";
test("从设置下载加密归档并通过浏览器恢复至空库", async ({ page }) => {
  const source = await server(
      (process.env.YO_BROWSER === "webkit"
        ? 20
        : process.env.YO_BROWSER === "firefox"
          ? 10
          : 0) + 4466,
    ),
    target = await server(
      (process.env.YO_BROWSER === "webkit"
        ? 20
        : process.env.YO_BROWSER === "firefox"
          ? 10
          : 0) + 4467,
    ),
    login = { username: "curator", password: password() },
    pass = password();
  const a = client(source.base);
  const button = (name) =>
    page.getByRole("button", { name, exact: true }).first();
  const field = (name) => page.getByLabel(name, { exact: true }).first();
  const errors = [];
  page.on("pageerror", (err) => errors.push(err.name));
  try {
    await a("setup", { locale: "en-US", ...login, encrypted: false });
    await a("sessions", login);
    await importFile(a, fixture(), "海.png", "new:清晨");
    await page.goto(source.base);
    await field("用户名").fill(login.username);
    await field("密码").fill(login.password);
    await button("登录").click();
    await button("设置").click();
    await field("作品集内视频位置").click();
    await page.getByRole("option", { name: "视频在后", exact: true }).click();
    await button("保存设置").click();
    await expect
      .poll(async () => (await a("status")).videoPosition)
      .toBe("last");
    await button("备份与恢复").click();
    await field("当前管理员密码").fill(login.password);
    await field("备份密码").fill(pass);
    await button("导出完整备份").click();
    const waiting = page.waitForEvent("download");
    await button("下载备份").click();
    const file = join(source.data, "test.ycb");
    await (await waiting).saveAs(file);
    const review = page.getByRole("alertdialog");
    await button("清理临时记录与文件").click();
    await expect(review).toContainText("无法再下载此备份");
    await page.keyboard.press("Escape");
    await expect(button("下载备份")).toBeVisible();
    await button("清理临时记录与文件").click();
    await review.getByRole("button", { name: "确认清理" }).click();
    await expect(button("下载备份")).toHaveCount(0);
    await page.goto(target.base);
    await button("从完整备份恢复").click();
    let uploads = 0;
    page.on("request", (r) => {
      if (r.url().endsWith("/admin/backup-uploads") && r.method() === "POST")
        uploads++;
    });
    await page.locator("input[type=file]").setInputFiles(file);
    await field("备份密码").fill(password());
    await button("检查备份").click();
    await expect(page.getByRole("alert")).toContainText("密码不正确");
    await field("备份密码").fill(pass);
    await button("检查备份").click();
    await expect(page.getByText(/核对快照 ·/)).toBeVisible();
    expect(uploads).toBe(1);
    await field("快照中的管理员用户名").fill(login.username);
    await field("快照中的管理员密码").fill(login.password);
    await expect(button("开始整库恢复")).toBeDisabled();
    await page
      .getByRole("checkbox", { name: "已核对快照，确认开始全库恢复" })
      .check();
    await button("开始整库恢复").click();
    await expect(button("登录")).toBeVisible({ timeout: 25000 });
    await field("用户名").fill(login.username);
    await field("密码").fill(login.password);
    await button("登录").click();
    await expect(button("清晨")).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await source.close();
    await target.close();
  }
});
