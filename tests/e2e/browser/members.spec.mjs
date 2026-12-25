import { test, expect } from "@playwright/test";
import { server, client, password } from "../support/api.mjs";

test("默认普通库、任务图标、成员搜索和管理员改名", async ({ page }) => {
  const s = await server(4597),
    a = client(s.base);
  const login = { username: "owner", password: password() };
  const button = (name) => page.getByRole("button", { name, exact: true });
  const field = (name) => page.getByLabel(name, { exact: true });
  try {
    await page.goto(s.base);
    await expect(
      page.getByRole("checkbox", { name: /云服务器/ }),
    ).not.toBeChecked();
    await field("用户名").fill(login.username);
    await field("密码").fill(login.password);
    await button("创建画廊").click();
    await expect(button("处理任务")).toBeVisible();
    const { version } = await (
      await page.request.get(s.base + "/api/status")
    ).json();
    expect(version).toMatch(/^\d+\.\d+\.\d+$/);
    const brand = page.locator(".sidebar .brand").first();
    await expect(brand).toHaveText("Yochacha v" + version);
    expect(
      await brand.evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBeTruthy();
    await button("处理任务").click();
    const history = button("查看历史记录");
    await expect(history).toBeVisible();
    expect(
      (await history.locator("svg").boundingBox()).width,
    ).toBeLessThanOrEqual(20);
    await button("待补传").click();
    await expect(page.locator(".task-empty .lucide-inbox")).toBeVisible();
    await page.keyboard.press("Escape");
    await page.goto(s.base + "/settings");
    await button("成员管理").click();
    await expect(button("修改用户名 owner")).toBeVisible();
    await expect(button("删除成员 owner")).toHaveCount(0);
    await page.setViewportSize({ width: 320, height: 740 });
    await button("创建账号").click();
    const modal = page.getByRole("dialog");
    await field("新用户名").fill("visitor");
    await field("初始密码").fill("simple");
    await modal.getByRole("button", { name: "创建账号" }).click();
    await expect(button("修改用户名 visitor")).toBeVisible();
    expect(
      await page.evaluate(() => document.body.scrollWidth <= innerWidth),
    ).toBeTruthy();
    await field("搜索成员").fill("VIS");
    await expect(button("修改用户名 owner")).toHaveCount(0);
    await button("修改用户名 visitor").click();
    await field("新用户名").fill("guest");
    await field("当前管理员密码").fill(login.password);
    await button("保存").click();
    const deletion = page.getByRole("alertdialog", { name: "删除成员" });
    await button("删除成员 guest").click();
    await expect(deletion.getByRole("button", { name: "取消" })).toBeFocused();
    await expect(button("删除成员")).toBeDisabled();
    await field("当前管理员密码").fill(login.password);
    await page.keyboard.press("Escape");
    await expect(deletion).toHaveCount(0);
    await button("删除成员 guest").click();
    await expect(field("当前管理员密码")).toHaveValue("");
    await field("当前管理员密码").fill(login.password);
    await button("删除成员").click();
    await expect(deletion).toHaveCount(0);
    await expect(button("删除成员 guest")).toHaveCount(0);
    await button("修改用户名 owner").click();
    await field("新用户名").fill("new-owner");
    await field("当前管理员密码").fill(login.password);
    await button("更新并重新登录").click();
    await expect(button("登录")).toBeVisible();
    await a("sessions", { ...login, username: "new-owner" });
    expect((await a("admin/users")).items.map((u) => u.username)).toEqual([
      "new-owner",
    ]);
  } finally {
    await s.close();
  }
});

test("成员改名使旧会话失效，校验权限、重名、过期表单和资料保护", async () => {
  const s = await server(4598),
    a = client(s.base),
    b = client(s.base);
  const admin = { username: "owner", password: password() },
    login = { username: "visitor", password: password() };
  try {
    await a("setup", { locale: "en-US", ...admin, encrypted: false });
    await a("sessions", admin);
    await a("admin/users", login);
    await b("sessions", login);
    login.password = password();
    await b("me/password", { password: login.password });
    await b("sessions", login);
    const [owner, guest] = (await a("admin/users")).items;
    const path = "admin/users/" + guest.id,
      body = { username: "visitor", currentPassword: admin.password };
    await b(path, body, "DELETE", 403);
    await b(path, { ...body, newUsername: "x" }, "PATCH", 403);
    await a(
      "admin/users/" + owner.id,
      { ...body, username: "owner" },
      "DELETE",
      409,
    );
    await a(path, { ...body, currentPassword: "no" }, "DELETE", 400);
    await a(path, { ...body, newUsername: "Owner" }, "PATCH", 409);
    await a(path, { ...body, newUsername: "changed" }, "PATCH");
    await b("admin/users", undefined, "GET", 401);
    await a(path, body, "DELETE", 409);
    await b("sessions", { ...login, username: "changed" });
    await b("collections", { title: "保留" });
    await a(path, { ...body, username: "changed" }, "DELETE", 409);
    expect((await b("collections")).items[0].title).toBe("保留");
  } finally {
    await s.close();
  }
});
