import { expect, test } from "@playwright/test";
import { client, password, server } from "../support/api.mjs";

const challenge = "/api/sessions/challenge";
const sessions = "/api/sessions";
const credentials = () => ({ username: "owner", password: password() });
const field = (page, name) => page.getByLabel(name, { exact: true });
const button = (page, name) => page.getByRole("button", { name, exact: true });

if ((process.env.YO_BROWSER ?? "chromium") === "chromium") {
  test.use({
    launchOptions: {
      args: [
        "--host-resolver-rules=MAP gallery.test 127.0.0.1",
        "--no-proxy-server",
      ],
    },
  });
}
test("非安全上下文中只预计算一次，回车登录并保持会话", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "Uses Chromium host mapping");
  const s = await server(0);
  const login = credentials();
  try {
    await client(s.base)("setup", {
      ...login,
      encrypted: false,
      locale: "zh-CN",
    });
    const origin = s.base.replace("127.0.0.1", "gallery.test");
    const challenges = [],
      logins = [];
    page.on("request", (r) => {
      if (r.url() === origin + challenge) challenges.push(r);
      if (r.url() === origin + sessions) logins.push(r);
    });
    await page.goto(origin);
    await expect(button(page, "登录")).toBeVisible();
    expect(
      await page.evaluate(() => [isSecureContext, !!crypto.subtle]),
    ).toEqual([false, false]);
    expect(challenges).toHaveLength(0);
    const worker = page.waitForEvent("worker", (w) =>
      w.url().includes("pow.worker"),
    );
    await field(page, "用户名").fill("ow");
    await worker;
    await field(page, "用户名").fill(login.username);
    await field(page, "密码").fill(login.password);
    expect(logins).toHaveLength(0);
    await field(page, "密码").press("Enter");
    await expect(button(page, "个人菜单")).toBeVisible();
    expect(challenges).toHaveLength(1);
    expect(challenges[0].postData()).toBeNull();
    expect(logins).toHaveLength(1);
    expect(logins[0].postDataJSON().proof.number).toEqual(expect.any(Number));
    await page.reload();
    await expect(button(page, "个人菜单")).toBeVisible();
    expect(challenges).toHaveLength(1);
  } finally {
    await s.close();
  }
});

test("挑战过期只重算一次，普通登录失败不重发", async ({ page }) => {
  const s = await server(0);
  const login = credentials();
  try {
    await client(s.base)("setup", {
      ...login,
      encrypted: false,
      locale: "zh-CN",
    });
    const salts = [];
    await page.route("**" + sessions, async (route) => {
      salts.push(route.request().postDataJSON().proof.challenge.salt);
      if (salts.length <= 2 || salts.length === 4)
        return route.fulfill({
          status: 410,
          json: {
            code: "pow_expired",
            message:
              "登录验证已过期，请重新登录。若反复过期，请检查设备和服务器的时间同步。",
          },
        });
      return route.continue();
    });
    await page.goto(s.base);
    await field(page, "用户名").fill(login.username);
    await field(page, "密码").fill("wrong");
    await button(page, "登录").click();
    await expect(page.getByRole("alert")).toHaveText(
      "登录验证已过期，请重新登录。若反复过期，请检查设备和服务器的时间同步。",
    );
    expect(salts).toHaveLength(2);
    await button(page, "登录").click();
    await expect(page.getByRole("alert")).toHaveText("用户名或密码不正确");
    expect(salts).toHaveLength(3);
    await field(page, "密码").fill(login.password);
    await button(page, "登录").click();
    await expect(button(page, "个人菜单")).toBeVisible();
    expect(salts).toHaveLength(5);
    expect(new Set(salts).size).toBe(5);
  } finally {
    await s.close();
  }
});

for (const encrypted of [false, true]) {
  test(`创建${encrypted ? "加密" : "普通"}画廊后自动登录失败，回到登录页`, async ({
    page,
  }) => {
    const s = await server(0);
    const login = credentials();
    try {
      let setups = 0;
      page.on("request", (r) => {
        if (r.url() === s.base + "/api/setup") setups++;
      });
      const clockError =
        "验证期间服务器时间发生变化，请检查服务器的日期、时间和自动同步设置后重试。";
      await page.route(
        "**" + sessions,
        (route) =>
          encrypted
            ? route.fulfill({
                status: 409,
                json: { code: "pow_clock_skew", message: clockError },
              })
            : route.abort(),
        { times: 1 },
      );
      await page.goto(s.base);
      await field(page, "用户名").fill(login.username);
      await field(page, "密码").fill(login.password);
      if (encrypted)
        await page.getByRole("checkbox", { name: /加密媒体文件/ }).check();
      await button(page, "创建画廊").click();
      await expect(button(page, "登录")).toBeVisible();
      await expect(
        page.getByText("画廊已创建，请输入密码登录。"),
      ).toBeVisible();
      if (encrypted)
        await expect(page.getByRole("alert")).toHaveText(clockError);
      await expect(field(page, "用户名")).toHaveValue(login.username);
      await expect(field(page, "密码")).toHaveValue("");
      await field(page, "密码").fill(login.password);
      await button(page, "登录").click();
      await expect(
        button(page, encrypted ? "生成恢复密钥" : "个人菜单"),
      ).toBeVisible();
      expect(setups).toBe(1);
    } finally {
      await s.close();
    }
  });
}

test("密码管理器未触发输入事件时，直接提交也只取一次挑战", async ({ page }) => {
  const s = await server(0);
  const login = credentials();
  try {
    await client(s.base)("setup", {
      ...login,
      encrypted: false,
      locale: "zh-CN",
    });
    let requests = 0,
      submissions = 0;
    page.on("request", (r) => {
      if (r.url() === s.base + challenge) requests++;
      if (r.url() === s.base + sessions) submissions++;
    });
    await page.goto(s.base);
    await expect(button(page, "登录")).toBeVisible();
    const { promise: gate, resolve: release } = Promise.withResolvers();
    await page.route("**/api/status", async (route) => {
      await gate;
      await route.continue();
    });
    const refresh = page.waitForRequest("**/api/status");
    await page.locator("form.credentials").evaluate((form, values) => {
      form.elements.namedItem("username").value = values.username;
      form.elements.namedItem("password").value = values.password;
      form.requestSubmit();
      form.requestSubmit();
    }, login);
    try {
      await refresh;
      await expect(
        page.locator('form.credentials button[type="submit"]'),
      ).toBeDisabled();
      await field(page, "密码").fill(login.password);
      await page
        .locator("form.credentials")
        .evaluate((form) => form.requestSubmit());
    } finally {
      release();
    }
    await expect(button(page, "个人菜单")).toBeVisible();
    expect(requests).toBe(1);
    expect(submissions).toBe(1);
  } finally {
    await s.close();
  }
});

test("创建后切回前台刷新状态，不会取消正在进行的自动登录", async ({ page }) => {
  const s = await server(0);
  const login = credentials();
  const { promise: gate, resolve: release } = Promise.withResolvers();
  try {
    await page.route("**" + sessions, async (route) => {
      await gate;
      await route.continue();
    });
    await page.goto(s.base);
    await field(page, "用户名").fill(login.username);
    await field(page, "密码").fill(login.password);
    const pending = page.waitForRequest("**" + sessions);
    await button(page, "创建画廊").click();
    await pending;
    await page.evaluate(() =>
      document.dispatchEvent(new Event("visibilitychange")),
    );
    await expect(page.getByRole("heading", { name: "欢迎回来" })).toBeVisible();
    release();
    await expect(button(page, "个人菜单")).toBeVisible();
  } finally {
    release();
    await s.close();
  }
});

test("连续输错后显示等待时间，静默升级验证，成功后恢复普通难度", async ({
  page,
  browserName,
}) => {
  const s = await server(0);
  const login = credentials();
  try {
    await client(s.base)("setup", {
      ...login,
      encrypted: false,
      locale: "zh-CN",
    });
    const origin =
      browserName === "chromium"
        ? s.base.replace("127.0.0.1", "gallery.test")
        : s.base;
    const submissions = [];
    page.on("request", (r) => {
      if (r.url() === origin + sessions)
        submissions.push(r.postDataJSON().proof.challenge.limit);
    });
    await page.goto(origin);
    await field(page, "用户名").fill(login.username);
    await field(page, "密码").fill("fixture-invalid");
    const submit = async () => {
      const result = page.waitForResponse(origin + sessions);
      await button(page, "登录").click();
      return result;
    };
    expect((await submit()).status()).toBe(400);
    expect((await submit()).status()).toBe(400);
    const limited = await submit();
    expect(limited.status()).toBe(429);
    expect(limited.headers()["retry-after"]).toBe("2");
    await expect(page.getByRole("alert")).toHaveText(
      "登录尝试过于频繁，请稍后重试。",
    );
    await expect(page.getByRole("button", { name: /秒后重试/ })).toBeDisabled();
    await field(page, "密码").fill(login.password);
    await expect(button(page, "登录")).toBeEnabled();
    expect(submissions).toHaveLength(3);
    const upgrade = await submit();
    expect(upgrade.status()).toBe(409);
    expect((await upgrade.json()).code).toBe("pow_upgrade");
    await expect(button(page, "个人菜单")).toBeVisible();
    expect(submissions).toEqual([327680, 327680, 327680, 327680, 655360]);
    await page.context().clearCookies();
    await page.reload();
    await field(page, "用户名").fill(login.username);
    await field(page, "密码").fill(login.password);
    expect((await submit()).status()).toBe(200);
    expect(submissions.at(-1)).toBe(327680);
    expect(submissions).toHaveLength(6);
  } finally {
    await s.close();
  }
});

test("挑战预取遇到服务限流时，切换用户名仍保留倒计时", async ({ page }) => {
  const s = await server(0);
  const login = credentials();
  try {
    await client(s.base)("setup", {
      ...login,
      encrypted: false,
      locale: "zh-CN",
    });
    let requests = 0;
    let submissions = 0;
    page.on("request", (r) => {
      if (r.url() === s.base + challenge) requests++;
      if (r.url() === s.base + sessions) submissions++;
    });
    await page.route(
      "**" + challenge,
      (route) =>
        route.fulfill({
          status: 429,
          headers: { "retry-after": "3" },
          json: { code: "login_busy", message: "登录请求较多，请稍后重试。" },
        }),
      { times: 1 },
    );
    await page.goto(s.base);
    const limited = page.waitForResponse(s.base + challenge);
    await field(page, "用户名").fill("example");
    await limited;
    await field(page, "密码").fill(login.password);
    await button(page, "登录").click();
    await expect(page.getByRole("alert")).toHaveText(
      "登录请求较多，请稍后重试。",
    );
    await field(page, "用户名").fill(login.username);
    await expect(page.getByRole("button", { name: /秒后重试/ })).toBeDisabled();
    await expect(button(page, "登录")).toBeEnabled();
    expect(requests).toBe(1);
    expect(submissions).toBe(0);
    await button(page, "登录").click();
    await expect(button(page, "个人菜单")).toBeVisible();
    expect(requests).toBe(2);
    expect(submissions).toBe(1);
  } finally {
    await s.close();
  }
});

test("普通 HTTP 常用设备退出后仍可在同名冷却期间一次登录", async ({
  page,
  browserName,
}) => {
  const s = await server(0);
  const login = credentials();
  const other = client(s.base);
  try {
    await other("setup", { ...login, encrypted: false, locale: "zh-CN" });
    const origin =
      browserName === "chromium"
        ? s.base.replace("127.0.0.1", "gallery.test")
        : s.base;
    const marker = async () =>
      (await page.context().cookies(origin + sessions)).find(
        (c) => c.name === "yo_device",
      );
    await page.goto(origin);
    const fill = async () => {
      await field(page, "用户名").fill(login.username);
      await field(page, "密码").fill(login.password);
    };
    await fill();
    await button(page, "登录").click();
    await button(page, "个人菜单").click();
    await button(page, "退出登录").click();
    await button(page, "确认退出").click();
    await expect(button(page, "登录")).toBeVisible();
    const before = await marker();
    expect(before).toMatchObject({
      httpOnly: true,
      secure: false,
      sameSite: "Strict",
      path: sessions,
    });
    const submissions = [];
    page.on("request", (req) => {
      if (req.url() === origin + sessions)
        submissions.push(req.postDataJSON().proof.challenge.limit);
    });
    await fill();
    const invalid = { ...login, password: "fixture-invalid" };
    await other("sessions", invalid, "POST", 400);
    await other("sessions", invalid, "POST", 400);
    await other("sessions", invalid, "POST", 429);
    await button(page, "登录").click();
    await expect(button(page, "个人菜单")).toBeVisible();
    expect(submissions).toEqual([327680]);
    const after = await marker();
    expect(after).toBeDefined();
    expect(after.value === before.value).toBe(false);
  } finally {
    await s.close();
  }
});

test("记住我仅在完整登录后保存，主动输入续期，退出保留偏好", async ({
  page,
  context,
}) => {
  const s = await server(0),
    login = credentials();
  const choice = page.getByRole("checkbox", { name: "记住我", exact: true });
  const state = async () =>
    (await (await page.request.get(s.base + "/api/status")).json()).user;
  const signIn = async () => {
    await field(page, "用户名").fill(login.username);
    await field(page, "密码").fill(login.password);
    await field(page, "密码").press("Enter");
    await expect(button(page, "个人菜单")).toBeVisible();
  };
  const logout = async () => {
    await button(page, "个人菜单").click();
    await button(page, "退出登录").click();
    await button(page, "确认退出").click();
    await expect(choice).toBeVisible();
  };
  const renewals = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/sessions/current/renew")) renewals.push(r);
  });
  try {
    await client(s.base)("setup", {
      ...login,
      encrypted: false,
      locale: "zh-CN",
    });
    await page.goto(s.base);
    await expect(choice).not.toBeChecked();
    await expect(choice).toHaveAccessibleDescription(/7 天.*1 年/);
    await expect(page.locator(".remember-choice")).toHaveText("记住我", {
      useInnerText: true,
    });
    await choice.press("Space");
    await expect(choice).toBeChecked();
    await page.reload();
    await expect(choice).not.toBeChecked();
    await page.locator(".remember-choice").click();
    await signIn();
    const first = await state();
    expect(first.rememberMe).toBe(true);
    const cookie = (await context.cookies()).find(
      (c) => c.name === "yo_session",
    );
    expect(cookie.httpOnly).toBe(true);
    expect(cookie.sameSite).toBe("Strict");
    expect(Math.abs(cookie.expires - first.expiresAt)).toBeLessThan(10);
    await page.goto("about:blank");
    await s.restart();
    await page.clock.install();
    await page.goto(s.base);
    await expect(button(page, "个人菜单")).toBeVisible();
    await page.evaluate(() => {
      window.dispatchEvent(new Event("scroll"));
      window.dispatchEvent(new Event("pointerdown"));
    });
    expect(renewals).toHaveLength(0);
    const renewal = page.waitForResponse((r) =>
      r.url().endsWith("/sessions/current/renew"),
    );
    await page.mouse.wheel(0, 100);
    expect((await renewal).status()).toBe(200);
    await page.keyboard.press("ArrowDown");
    expect(renewals).toHaveLength(1);
    expect(renewals[0].postDataJSON().sessionId).toBe(first.sessionId);
    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", {
        configurable: true,
        value: true,
      });
      document.dispatchEvent(new Event("visibilitychange"));
      delete document.hidden;
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await page.clock.fastForward(65_000);
    await expect(button(page, "个人菜单")).toBeVisible();
    expect(renewals).toHaveLength(1);
    const otherTab = await context.newPage();
    await otherTab.goto(s.base);
    await expect(button(otherTab, "个人菜单")).toBeVisible();
    await logout();
    await expect(otherTab.locator(".remember-choice")).toBeVisible();
    await otherTab.close();
    await expect(choice).toBeChecked();
    await choice.uncheck();
    await signIn();
    expect((await state()).rememberMe).toBe(false);
    await logout();
    await expect(choice).not.toBeChecked();
    expect(renewals).toHaveLength(2);
  } finally {
    await s.close();
  }
});

test("手机登录选项支持五种语言、窄屏和不可用的本地存储", async ({ page }) => {
  const s = await server(0),
    login = credentials();
  try {
    await client(s.base)("setup", {
      ...login,
      encrypted: false,
      locale: "zh-CN",
    });
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "locks", {
        get() {
          throw new DOMException("storage disabled", "SecurityError");
        },
      });
      Object.defineProperty(window, "localStorage", {
        get() {
          throw new Error("storage disabled");
        },
      });
    });
    await page.goto(s.base);
    const choice = page.locator(".remember-choice");
    await expect(choice).toBeVisible();
    for (const [width, height] of [
      [320, 480],
      [375, 650],
      [430, 760],
      [870, 760],
      [871, 650],
      [1280, 800],
    ]) {
      await page.setViewportSize({ width, height });
      for (const language of [
        "繁體中文",
        "English",
        "日本語",
        "한국어",
        "简体中文",
      ]) {
        await page.locator(".front [role=combobox]").click();
        await page.getByRole("option", { name: language, exact: true }).click();
        await choice.click();
        const box = await choice.boundingBox();
        expect(box.height).toBeGreaterThanOrEqual(44);
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(width);
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth),
        ).toBeLessThanOrEqual(width);
      }
    }
    await page.setViewportSize({ width: 320, height: 360 });
    await expect(choice.locator("input")).not.toBeChecked();
    await field(page, "用户名").fill(login.username);
    await field(page, "密码").fill(login.password);
    await choice.click();
    await button(page, "登录").click();
    await expect(button(page, "打开导航")).toBeVisible();
    expect(
      (await (await page.request.get(s.base + "/api/status")).json()).user
        .rememberMe,
    ).toBe(true);
  } finally {
    await s.close();
  }
});
