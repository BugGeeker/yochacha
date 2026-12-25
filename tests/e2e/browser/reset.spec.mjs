import { test, expect } from "@playwright/test";
import { loginBody, server, client, password } from "../support/api.mjs";
test("移动端清盘要求准确文字和独立的第二次确认，取消后需重新验证", async ({
  page,
}) => {
  const s = await server(4632),
    a = client(s.base);
  const login = { username: "owner", password: password() };
  const button = (name) => page.getByRole("button", { name, exact: true });
  try {
    await a("setup", { locale: "en-US", ...login, encrypted: false });
    await page.request.post(s.base + "/api/sessions", {
      headers: { "x-yochacha": "1" },
      data: await loginBody(s.base, login),
    });
    await page.setViewportSize({ width: 320, height: 700 });
    await page.goto(s.base + "/settings");
    await button("备份与恢复").click();
    const modal = page.getByRole("alertdialog");
    for (const cancel of [true, false]) {
      await button("清空全盘数据").click();
      const input = modal.getByLabel("确认文字");
      await expect(input).toHaveValue("");
      await modal.getByLabel("当前管理员密码").fill(login.password);
      await input.fill("永久清空全部数据 ");
      await expect(button("继续确认")).toBeDisabled();
      await input.fill("永久清空全部数据");
      await button("继续确认").click();
      await expect(modal.getByRole("alert")).toContainText("无法恢复");
      expect(await modal.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(
        true,
      );
      expect((await a("status")).setup).toBe(false);
      if (cancel) await button("取消").click();
    }
    await button("确认永久清空").click();
    await expect(button("创建画廊")).toBeVisible();
    expect((await a("status")).setup).toBe(true);
    await button("从完整备份恢复").click();
    await expect(button("清空全盘数据")).toHaveCount(0);
  } finally {
    await s.close();
  }
});
