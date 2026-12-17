import { test, expect } from "@playwright/test";
import {
  loginBody,
  server,
  client,
  fixture,
  importFile,
} from "../support/api.mjs";

test("短密码登录、更换凭据与恢复后仍能读取原有加密媒体", async ({ page }) => {
  const s = await server(4496);
  const a = client(s.base);
  const login = { username: "curator", password: "7" };
  const button = (name) => page.getByRole("button", { name, exact: true });
  const field = (name) => page.getByLabel(name, { exact: true });
  async function signIn(password) {
    await field("用户名").fill(login.username);
    await field("密码").fill(password);
    await button("登录").click();
    await expect(button("个人菜单")).toBeVisible();
  }
  try {
    await page.goto(s.base);
    await field("用户名").fill(login.username);
    await field("密码").fill(login.password);
    await page.getByRole("checkbox", { name: /加密媒体文件/ }).check();
    await expect(page.getByText(/短密码更容易/)).toBeVisible();
    await button("创建画廊").click();
    await expect(button("生成恢复密钥")).toBeVisible();
    await field("密码").fill(login.password);
    await button("生成恢复密钥").click();
    const old = await page.locator(".secret").innerText();
    await button("我已安全备份").click();
    await field("恢复密钥").fill(old);
    await button("验证并进入画廊").click();
    await expect(button("个人菜单")).toBeVisible();
    await a("sessions", login);
    const src = fixture();
    const asset = await importFile(a, src, "画稿.png", "");
    await a("vault/lock", {});
    await signIn(login.password);
    await button("个人菜单").click();
    await button("账号安全").click();
    await field("当前密码").fill("9");
    await field("新密码").fill("8");
    await field("确认新密码").fill("8");
    await page.getByRole("checkbox", { name: /同时更换恢复密钥/ }).check();
    await button("生成新恢复密钥").click();
    await expect(page.getByText("当前密码不正确")).toBeVisible();
    await field("当前密码").fill(login.password);
    await button("生成新恢复密钥").click();
    const fresh = await page.locator(".secret").innerText();
    await button("已备份，继续验证").click();
    await field("新恢复密钥").fill(old);
    await button("验证并保存").click();
    await expect(page.getByText(/新恢复密钥不匹配/)).toBeVisible();
    await a("sessions", login);
    await a("me/security/confirm", { recovery: fresh }, "POST", 409);
    await field("新恢复密钥").fill(fresh);
    await button("验证并保存").click();
    await expect(button("登录")).toBeVisible();
    await a("gallery", undefined, "GET", 401);
    await a("sessions", login, "POST", 400);
    await a("vault/recover", { ...login, recovery: old }, "POST", 400);
    await signIn("8");
    await expect(page.locator(".tile")).toHaveCount(1);
    const upload = button("导入");
    await expect(upload.getByText("导入")).toBeVisible();
    await expect(upload).not.toHaveClass(/primary/);
    await button("个人菜单").click();
    await button("退出登录").click();
    await expect(button("确认退出")).toBeVisible();
    await button("取消").click();
    await expect(page.locator(".tile")).toHaveCount(1);
    await page.setViewportSize({ width: 320, height: 740 });
    await expect(upload.getByText("导入")).toBeHidden();
    await expect(upload).toHaveCSS("width", "44px");
    await expect(upload).toHaveCSS("height", "44px");
    await upload.click();
    await expect(button("选择文件")).toBeVisible();
    await button("关闭").click();
    await button("打开导航").click();
    await button("个人菜单").click();
    await button("退出登录").click();
    await expect(button("确认退出")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await button("打开导航").click();
    await button("个人菜单").click();
    await button("退出登录").click();
    await button("确认退出").click();
    await page.setViewportSize({ width: 1280, height: 800 });
    await button("使用恢复密钥").click();
    await field("用户名").fill("incorrect");
    await field("恢复密钥").fill(fresh);
    await field("新密码").fill("新");
    await button("重设密码").click();
    await expect(page.getByText(/请核对用户名和恢复密钥/)).toBeVisible();
    await field("用户名").fill(login.username);
    await button("重设密码").click();
    await expect(page.getByText(/密码已重设/)).toBeVisible();
    await signIn("新");
    await a("sessions", { ...login, password: "新" });
    const p = "assets/" + asset;
    const original = await a(p + "/playback");
    expect(await a(p + "/variants/" + original.id)).toEqual(src);
  } finally {
    await s.close();
  }
});

test("普通库接受短密码，拒绝空密码和超过上限的密码", async () => {
  const s = await server(4496);
  const a = client(s.base),
    b = client(s.base);
  const login = { username: "admin", password: "x" };
  try {
    for (const password of ["", "文".repeat(257)])
      await a(
        "setup",
        { locale: "en-US", ...login, password, encrypted: false },
        "POST",
        400,
      );
    await a("setup", { locale: "en-US", ...login, encrypted: false });
    await a("sessions", login);
    const member = { username: "viewer", password: "a" };
    await a("admin/users", member);
    await b("sessions", member);
    await b("me/password", { password: "b" });
    await b("sessions", { ...member, password: "b" });
    await b(
      "me/security",
      { currentPassword: "b", password: "c", rotateRecovery: true },
      "POST",
      403,
    );
    await b("me/security", { currentPassword: "b", password: "c" });
    await b("sessions", { ...member, password: "c" });
    const long = "文".repeat(256);
    await a("me/security", { currentPassword: login.password, password: long });
    await a("sessions", { ...login, password: long });
  } finally {
    await s.close();
  }
});

test("在账号安全中改名，保留加密媒体和原恢复密钥", async ({ page }) => {
  const s = await server(4493);
  const a = client(s.base);
  const before = { username: "curator", password: "gallery7" };
  const after = { ...before, username: "画廊主人" };
  const button = (name) => page.getByRole("button", { name, exact: true });
  const field = (name) => page.getByLabel(name, { exact: true });
  try {
    await a("setup", { locale: "en-US", ...before, encrypted: true });
    const owner = await a("sessions", before);
    const key = await a("vault/setup", before);
    await a("vault/verify-recovery", key);
    await a("admin/users", { username: "Member", password: "x" });
    const bytes = fixture();
    const asset = await importFile(a, bytes, "样张.png", "");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(s.base);
    await field("用户名").fill(before.username);
    await field("密码").fill(before.password);
    await button("登录").click();
    await button("打开导航").click();
    await button("个人菜单").click();
    await button("账号安全").click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    for (const [width, height] of [
      [844, 390],
      [390, 844],
    ]) {
      await page.setViewportSize({ width, height });
      await expect
        .poll(() => dialog.boundingBox())
        .toEqual({
          x: 0,
          y: 0,
          width,
          height,
        });
      await expect(button("用户名")).toHaveCSS("min-height", "44px");
    }
    await field("当前密码").fill("discard");
    await button("用户名").click();
    await expect(field("当前密码")).toHaveValue("");
    await expect(field("新用户名")).toHaveValue(before.username);
    await field("当前密码").fill(before.password);
    await expect(button("修改用户名")).toBeDisabled();
    await field("新用户名").fill("member");
    await button("修改用户名").click();
    await expect(page.getByRole("alert")).toHaveText("该用户名已被使用");
    await field("新用户名").fill(after.username);
    await field("当前密码").fill("wrong");
    await button("修改用户名").click();
    await expect(page.getByRole("alert")).toHaveText("当前密码不正确");
    expect((await a("status")).user.username).toBe(before.username);
    await field("当前密码").fill(after.password);
    await button("修改用户名").click();
    await expect(page.getByText(/用户名已更新/)).toBeVisible();
    await a("gallery", undefined, "GET", 401);
    await a("sessions", before, "POST", 400);
    await a("vault/recover", { ...before, ...key }, "POST", 400);
    await field("用户名").fill(after.username);
    await field("密码").fill(after.password);
    await button("登录").click();
    await expect(page.locator(".tile")).toHaveCount(1);
    await a("vault/recover", { ...after, ...key, password: "restored" });
    await expect(button("登录")).toBeVisible();
    const current = await a("sessions", { ...after, password: "restored" });
    expect(current.id).toBe(owner.id);
    expect(current.admin).toBe(true);
    const path = "assets/" + asset;
    const original = await a(path + "/playback");
    expect(await a(path + "/variants/" + original.id)).toEqual(bytes);
  } finally {
    await s.close();
  }
});

test("普通库校验用户名，两台设备同时修改仅一次生效", async ({ playwright }) => {
  const s = await server(4493);
  const a = client(s.base);
  const login = { username: "curator", password: "x" };
  const headers = { "x-yochacha": "1" };
  const contexts = await Promise.all(
    [1, 2].map(() =>
      playwright.request.newContext({
        baseURL: s.base,
        extraHTTPHeaders: headers,
      }),
    ),
  );
  try {
    await a("setup", { locale: "en-US", ...login, encrypted: false });
    const rename = (username) => ({
      username,
      currentPassword: login.password,
    });
    await a("me/username", rename("new"), "PATCH", 401);
    await a("sessions", login);
    for (const name of [
      "",
      " 顾客",
      "换行\n名",
      "文".repeat(27),
      login.username,
    ]) {
      await a("me/username", rename(name), "PATCH", 400);
    }
    const names = ["a".repeat(80), "b".repeat(80)];
    for (const device of contexts) {
      expect(
        (
          await device.post("/api/sessions", {
            data: await loginBody(s.base, login),
          })
        ).ok(),
      ).toBe(true);
    }
    const saves = await Promise.all(
      contexts.map((device, i) =>
        device.patch("/api/me/username", { data: rename(names[i]) }),
      ),
    );
    expect(saves.map((r) => r.status()).sort()).toEqual([200, 401]);
    await a("gallery", undefined, "GET", 401);
    const winner = names[saves.findIndex((r) => r.ok())];
    const account = await a("sessions", { ...login, username: winner });
    expect(account.username).toBe(winner);
  } finally {
    await Promise.all(contexts.map((c) => c.dispose()));
    await s.close();
  }
});
