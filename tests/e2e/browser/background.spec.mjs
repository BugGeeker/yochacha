import { test, expect } from "@playwright/test";
import { server, loginBody, password, client } from "../support/api.mjs";
import { asset, collection, seedPages } from "../support/collection-pages.mjs";

const button = (page, name) => page.getByRole("button", { name, exact: true });
const status = "**/api/status";
async function loginPage(page, s, login, path) {
  const response = await page.request.post(s.base + "/api/sessions", {
    headers: { "x-yochacha": "1" },
    data: await loginBody(s.base, login),
  });
  expect(response.ok()).toBeTruthy();
  await page.route("**/playback*", (r) => r.fulfill({ status: 404 }));
  await page.goto(s.base + path);
}
async function pageEvent(page, type) {
  await page.evaluate(
    (type) =>
      window.dispatchEvent(new PageTransitionEvent(type, { persisted: true })),
    type,
  );
}
async function switchApps(page) {
  const refreshed = page.waitForResponse(status);
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", {
      configurable: true,
      value: true,
    });
    document.dispatchEvent(new Event("visibilitychange"));
    delete document.hidden;
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await refreshed;
}
async function back(page) {
  await pageEvent(page, "pagehide");
  const refreshed = page.waitForResponse(status);
  await pageEvent(page, "pageshow");
  await refreshed;
}

test("后台隐藏开关独立保存，返回缓存保留位置，手动隐藏仅随整页刷新结束", async ({
  page,
}) => {
  const s = await server(0);
  const resume = button(page, "继续浏览");
  const setting = page.getByRole("switch", { name: "后台自动隐藏画廊" });
  const progress = page.locator(".progress");
  const release = Promise.withResolvers();
  try {
    const { login, api } = await seedPages(s, 64);
    await loginPage(page, s, login, "/collections/" + collection);
    await expect(progress).toBeVisible();
    await switchApps(page);
    await expect(progress).toBeVisible();
    await back(page);
    await expect(resume).toBeVisible();
    await resume.click();
    await expect(progress).toBeVisible();
    await page.goto(s.base + "/settings");
    await expect(setting).toBeChecked();
    await expect(setting).toHaveAccessibleDescription(/所有成员/);
    await page.setViewportSize({ width: 375, height: 812 });
    await setting.click();
    await button(page, "保存设置").click();
    await expect(page.getByText("已保存", { exact: true })).toBeVisible();
    expect(await api("status")).toMatchObject({
      autoHideGallery: false,
      privacyAction: "hide",
    });
    await page.reload();
    await expect(setting).not.toBeChecked();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(375);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(s.base + "/collections/" + collection);
    await page
      .locator("#read-" + asset(28))
      .evaluate((el) => el.scrollIntoView({ block: "center" }));
    await expect(progress).toHaveText("29 / 64");
    const y = await page.evaluate(() => scrollY);
    expect(y).toBeGreaterThan(0);
    await pageEvent(page, "pagehide");
    await expect(progress).toBeHidden();
    await expect(resume).toHaveCount(0);
    await page.route(
      status,
      async (r) => {
        await release.promise;
        await r.continue();
      },
      { times: 1 },
    );
    const pending = page.waitForRequest(status);
    await pageEvent(page, "pageshow");
    await pending;
    await expect(progress).toBeHidden();
    await expect(resume).toHaveCount(0);
    release.resolve();
    await expect(progress).toBeVisible();
    await expect(progress).toHaveText("29 / 64");
    expect(await page.evaluate(() => scrollY)).toBe(y);
    await button(page, "快速隐藏").click();
    await back(page);
    await expect(resume).toBeVisible();
    await resume.click();
    await expect(progress).toBeVisible();
    await page.keyboard.press("Shift+Escape");
    await switchApps(page);
    await expect(resume).toBeVisible();
    await page.reload();
    await expect(progress).toBeVisible();
    await expect(resume).toHaveCount(0);
  } finally {
    release.resolve();
    await s.close();
  }
});

test("事件流重连不打断当前页面，迟到的响应不能解除主动隐藏或跨设备锁定", async ({
  page,
  browser,
}) => {
  const s = await server(0);
  const other = await browser.newPage({ locale: "zh-CN" });
  const resume = button(page, "继续浏览");
  const view = page.locator(".progress");
  const release = Promise.withResolvers();
  try {
    const { login, api } = await seedPages(s, 16);
    // Drive stream failures independently of the healthy HTTP endpoint.
    await page.addInitScript(() => {
      window.EventSource = class extends EventTarget {
        static CLOSED = 2;
        readyState = 0;
        constructor() {
          super();
          window.stream = this;
        }
        close() {}
      };
    });
    const stream = (type) =>
      page.evaluate((t) => window.stream["on" + t](), type);
    await loginPage(page, s, login, "/collections/" + collection);
    await expect(view).toBeVisible();
    await stream("error");
    const initialCheck = page.waitForResponse(status);
    await stream("open");
    await initialCheck;
    await expect(view).toBeVisible();
    await expect(resume).toHaveCount(0);
    await api(
      "admin/settings",
      { hours: 24, encrypted: false, autoHideGallery: false },
      "PATCH",
    );
    await switchApps(page);
    await expect(view).toBeVisible();
    await page.route(
      status,
      (r) => r.fulfill({ status: 503, body: "offline" }),
      { times: 1 },
    );
    await stream("error");
    await expect(button(page, "重新连接")).toBeVisible();
    await expect(view).toBeVisible();
    await stream("open");
    await expect(view).toBeVisible();
    await expect(button(page, "重新连接")).toHaveCount(0);
    await expect(resume).toHaveCount(0);
    const pending = page.waitForRequest(status);
    await page.route(
      status,
      async (r) => {
        const response = await r.fetch();
        await release.promise;
        await r.fulfill({ response });
      },
      { times: 1 },
    );
    await stream("error");
    await pending;
    await expect(view).toBeVisible();
    await expect(button(page, "重新连接")).toBeVisible();
    await page.keyboard.press("Shift+Escape");
    const finished = page.waitForResponse(status);
    release.resolve();
    await finished;
    const rechecked = page.waitForResponse(status);
    await stream("open");
    await rechecked;
    await expect(resume).toBeVisible();
    await resume.click();
    await expect(view).toBeVisible();
    await loginPage(other, s, login, "/");
    await expect(button(other, "个人菜单")).toBeVisible();
    await pageEvent(page, "pagehide");
    await other.keyboard.press("Shift+Escape");
    await button(other, "锁定所有设备").click();
    await expect(button(other, "登录")).toBeVisible();
    await pageEvent(page, "pageshow");
    await expect(button(page, "登录")).toBeVisible();
    await expect(view).toHaveCount(0);
    await expect(resume).toHaveCount(0);
  } finally {
    release.resolve();
    await other.close();
    await s.close();
  }
});

test("后台健康检查中断仅弹窗提醒，恢复不打断当前页面且不能沿用已失效的登录", async ({
  page,
}) => {
  const s = await server(0);
  const release = Promise.withResolvers();
  try {
    const { login, api } = await seedPages(s, 16);
    await api(
      "admin/settings",
      { hours: 24, encrypted: false, autoHideGallery: false },
      "PATCH",
    );
    await page.clock.install();
    await loginPage(page, s, login, "/collections/" + collection);
    const view = page.locator(".progress");
    await expect(view).toBeVisible();
    await pageEvent(page, "pagehide");
    await page.route("**/api/health", (r) => r.abort(), { times: 1 });
    await page.clock.fastForward(16000);
    await expect(button(page, "重新连接")).toBeVisible();
    // An offline probe must keep the current page mounted behind the popup.
    await expect(view).toBeVisible();
    await expect(page.locator(".sidebar")).toHaveCount(1);
    await page.route(status, async (r) => {
      await release.promise;
      await r.continue();
    });
    const pending = page.waitForRequest(status);
    await pageEvent(page, "pageshow");
    await pending;
    // Revalidation keeps the current page mounted until the response arrives.
    await expect(page.locator(".sidebar")).toHaveCount(1);
    await expect(view).toBeVisible();
    await expect(button(page, "重新连接")).toBeVisible();
    await expect(button(page, "继续浏览")).toHaveCount(0);
    release.resolve();
    await expect(view).toBeVisible();
    await expect(button(page, "重新连接")).toHaveCount(0);
    await pageEvent(page, "pagehide");
    await page.context().clearCookies();
    await pageEvent(page, "pageshow");
    await expect(button(page, "登录")).toBeVisible();
    await expect(view).toHaveCount(0);
  } finally {
    release.resolve();
    await s.close();
  }
});

test("普通成员从后台返回时重新核对共享权限", async ({ page }) => {
  const s = await server(0);
  try {
    const { api } = await seedPages(s, 16);
    const login = { username: "viewer", password: password() };
    const member = client(s.base);
    await api("admin/users", login);
    await member("sessions", login);
    login.password = password();
    await member("me/password", { password: login.password });
    await api(
      "admin/settings",
      { hours: 24, encrypted: false, autoHideGallery: false },
      "PATCH",
    );
    const path = "collections/" + collection + "/shares";
    const grant = await api(path, { username: login.username });
    await loginPage(page, s, login, "/shared/" + collection);
    const view = page.locator(".progress");
    await expect(view).toBeVisible();
    await back(page);
    await expect(view).toBeVisible();
    await pageEvent(page, "pagehide");
    await expect(view).toHaveCount(0);
    await api(path + "/" + grant.id, undefined, "DELETE");
    await pageEvent(page, "pageshow");
    await expect(page.getByText("此共享已不可用")).toBeVisible();
    await expect(page.locator(".reader article")).toHaveCount(0);
    await expect(button(page, "继续浏览")).toHaveCount(0);
  } finally {
    await s.close();
  }
});

test("设置页刷新时同步其他设备的隐私设置，保存时只改动选中的隐私项", async ({
  page,
}) => {
  const s = await server(0);
  try {
    const { login, api } = await seedPages(s, 8);
    const toggle = page.getByRole("switch", { name: "后台自动隐藏画廊" });
    const action = page.getByRole("combobox", { name: "顶部按钮行为" });
    await loginPage(page, s, login, "/settings");
    await expect(toggle).toBeChecked();
    const settings = { hours: 24, encrypted: false };
    await api(
      "admin/settings",
      { ...settings, autoHideGallery: false },
      "PATCH",
    );
    await switchApps(page);
    await expect(toggle).not.toBeChecked({ timeout: 2000 });
    await toggle.click();
    await switchApps(page);
    await expect(toggle).toBeChecked();
    await api(
      "admin/settings",
      { ...settings, privacyAction: "blur" },
      "PATCH",
    );
    await button(page, "保存设置").click();
    await expect(page.getByText("已保存", { exact: true })).toBeVisible();
    await expect(action).toContainText("模糊图片");
    expect(await api("status")).toMatchObject({
      autoHideGallery: true,
      privacyAction: "blur",
    });
    await api(
      "admin/settings",
      { ...settings, autoHideGallery: false },
      "PATCH",
    );
    await action.click();
    await page.getByRole("option", { name: "快速隐藏" }).click();
    await button(page, "保存设置").click();
    await expect(toggle).not.toBeChecked();
    expect(await api("status")).toMatchObject({
      autoHideGallery: false,
      privacyAction: "hide",
    });
  } finally {
    await s.close();
  }
});

test("事件流被拒后重新订阅，仍能收到另一台设备的锁定通知", async ({ page }) => {
  const s = await server(0);
  try {
    const { login, api } = await seedPages(s, 8);
    await api(
      "admin/settings",
      { hours: 24, encrypted: false, autoHideGallery: false },
      "PATCH",
    );
    // An HTTP error may permanently close EventSource even when health stays OK.
    await page.route(
      "**/api/events",
      (route) => route.fulfill({ status: 503 }),
      { times: 1 },
    );
    const reopened = page.waitForResponse(
      (r) => r.url() === s.base + "/api/events" && r.ok(),
      { timeout: 12000 },
    );
    await loginPage(page, s, login, "/collections/" + collection);
    await reopened;
    await expect(page.locator(".progress")).toBeVisible();
    await api("vault/lock", {});
    await expect(button(page, "登录")).toBeVisible();
    await expect(page.locator(".reader article")).toHaveCount(0);
  } finally {
    await s.close();
  }
});
