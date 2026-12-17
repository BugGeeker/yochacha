import { test, expect } from "@playwright/test";
import {
  loginBody,
  client,
  server,
  password,
  fixture,
  importFile,
} from "../support/api.mjs";
test("初始化语言、站点回退、跨设备账号偏好和管理权限", async ({ browser }) => {
  const s = await server(4527);
  const first = await browser.newPage({
    locale: "fr-FR",
    viewport: { width: 360, height: 780 },
  });
  const second = await browser.newPage({ locale: "en-US" });
  try {
    let interruptions = 0;
    await first.route(
      "**/api/status",
      (route) => {
        interruptions++;
        return route.abort("connectionreset");
      },
      { times: 2 },
    );
    await first.goto(s.base);
    await expect(first.locator("h1")).toHaveText("Create your private gallery");
    expect(interruptions).toBe(2);
    const input = first.locator(".credentials input[autocomplete=username]");
    await expect(input).toHaveCSS("font-size", "16px");
    expect((await input.boundingBox()).height).toBeGreaterThanOrEqual(48);
    await expect(
      first.locator(".credentials input[type=password]"),
    ).toHaveCount(1);
    for (const [language, title] of [
      ["한국어", "개인 갤러리 만들기"],
      ["繁體中文", "建立私人藝廊"],
      ["简体中文", "创建私人画廊"],
      ["日本語", "プライベートギャラリーを作成"],
    ]) {
      await first.locator(".front").getByRole("combobox").click();
      await first.getByRole("option", { name: language, exact: true }).click();
      await expect(first.locator("h1")).toHaveText(title);
      expect(
        await first.evaluate(() => document.body.scrollWidth <= innerWidth),
      ).toBeTruthy();
    }
    const owner = { username: "owner", password: password() },
      a = client(s.base);
    await a("setup", {
      ...owner,
      locale: "ja-JP",
      encrypted: false,
    });
    await first.reload();
    await expect(first.locator("h1")).toHaveText("おかえりなさい");
    await a("sessions", owner);
    await a("me/language", { locale: "bad" }, "PATCH", 400);
    await a("me/language", { locale: "ko-KR" }, "PATCH");
    await second.request.post(s.base + "/api/sessions", {
      headers: { "x-yochacha": "1" },
      data: await loginBody(s.base, owner),
    });
    const localized = await second.request.get(s.base + "/api/not-found", {
      headers: { "accept-language": "en-US" },
    });
    expect(localized.headers()["content-language"]).toBe("ko-KR");
    expect((await localized.json()).message).toBe(
      "콘텐츠를 사용할 수 없습니다",
    );
    await second.goto(s.base);
    await expect(second.locator("html")).toHaveAttribute("lang", "ko-KR");
    await second.locator(".identity").click();
    await second
      .locator(".profile .preference:not(.skin-tone)")
      .getByRole("combobox")
      .click();
    await second
      .getByRole("option", { name: "简体中文", exact: true })
      .click();
    await expect.poll(async () => (await a("status")).locale).toBe("zh-CN");
    await second.reload();
    await expect(
      second.getByRole("button", { name: "设置", exact: true }),
    ).toBeVisible();
    const member = { username: "member", password: password() };
    await a("admin/users", member);
    const b = client(s.base);
    await b("sessions", member);
    member.password = password();
    await b("me/password", { password: member.password });
    await b("sessions", member);
    await b("admin/users", undefined, "GET", 403);
    await first.request.post(s.base + "/api/sessions", {
      headers: { "x-yochacha": "1" },
      data: await loginBody(s.base, member),
    });
    await first.goto(s.base + "/settings");
    await expect(first.locator(".admin-page")).toHaveCount(0);
    await expect(first.locator("h1")).toHaveText("アクセス権がありません");
  } finally {
    await first.close();
    await second.close();
    await s.close();
  }
});
test("缺少媒体工具时不创建管理员", async ({ page }) => {
  const path = process.env.PATH;
  let s;
  try {
    process.env.PATH = "/nonexistent";
    s = await server(4528);
  } finally {
    process.env.PATH = path;
  }
  try {
    await page.goto(s.base);
    await expect(page.getByRole("alert")).toContainText("ffprobe");
    await expect(page.locator("form")).toHaveCount(0);
    const a = client(s.base);
    await a(
      "setup",
      {
        locale: "en-US",
        username: "owner",
        password: password(),
        encrypted: false,
      },
      "POST",
      400,
    );
    expect((await a("status")).setup).toBe(true);
  } finally {
    await s.close();
  }
});
test("首次登录缩略图自动重试并保留无障碍名称", async ({ page }) => {
  const s = await server(4529),
    a = client(s.base),
    login = { username: "owner", password: password() };
  try {
    await a("setup", { locale: "en-US", ...login, encrypted: false });
    await a("sessions", login);
    const id = await importFile(a, fixture(), "sample.png", "");
    await expect
      .poll(async () => (await a("gallery")).items[0].thumbnail, {
        timeout: 50000,
      })
      .toBeTruthy();
    let count = 0;
    await page.route("**/assets/" + id + "/variants/**", (route) =>
      ++count < 3 ? route.abort() : route.continue(),
    );
    await page.goto(s.base);
    await page.getByLabel("用户名", { exact: true }).fill(login.username);
    await page.getByLabel("密码", { exact: true }).fill(login.password);
    await page.getByRole("button", { name: "登录", exact: true }).click();
    await expect
      .poll(() =>
        page
          .locator(".preview img")
          .evaluateAll((imgs) => imgs.some((img) => img.naturalWidth > 0)),
      )
      .toBe(true);
    expect(count).toBe(3);
    await expect(page.locator(".preview")).toHaveAttribute(
      "aria-label",
      /sample/,
    );
    await expect(page.locator(".tile .row")).toContainText("sample.png");
  } finally {
    await s.close();
  }
});
test("作品集首屏直接加载一次缩略图，浏览器缓存命中仍须通过权限检查", async ({
  page,
}) => {
  const s = await server(4530);
  const a = client(s.base);
  const login = { username: "owner", password: password() };
  try {
    await a("setup", { locale: "en-US", ...login, encrypted: false });
    await a("sessions", login);
    const id = await importFile(a, fixture(), "preview.png", "new:album");
    const collection = "collections/" + (await a("collections")).items[0].id;
    await expect
      .poll(async () => (await a(collection)).items[0].thumbnail, {
        timeout: 50000,
      })
      .toBeTruthy();
    const { thumbnail } = (await a(collection)).items[0];
    const url = s.base + "/api/assets/" + id + "/variants/" + thumbnail;
    const request = page.request;
    await request.post(s.base + "/api/sessions", {
      headers: { "x-yochacha": "1" },
      data: await loginBody(s.base, login),
    });
    const first = await request.get(url);
    expect(first.status()).toBe(200);
    expect(first.headers()["cache-control"]).toBe(
      "private, no-cache, must-revalidate",
    );
    expect(first.headers().vary).toContain("Cookie");
    const etag = first.headers().etag;
    expect(etag).toBe('"' + thumbnail + '"');
    const headers = { "If-None-Match": etag };
    const hit = await request.get(url, { headers });
    expect(hit.status()).toBe(304);
    expect((await hit.body()).length).toBe(0);
    const partial = await request.get(url, { headers: { range: "bytes=0-5" } });
    expect(partial.status()).toBe(206);
    expect(partial.headers()["cache-control"]).toBe("no-store");
    // A fresh Chrome profile may report an estimated mobile downlink even
    // on loopback. Exercise both policies independently of host estimates.
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "connection", {
        value: {
          effectiveType: "4g",
          downlink: 10,
          rtt: 20,
          saveData: sessionStorage.getItem("saveData") === "1",
        },
      });
    });
    const requests = [];
    page.on("request", (r) => {
      if (r.url() === url) requests.push(r.resourceType());
    });
    await page.goto(s.base + "/" + collection + "?view=grid");
    const tile = page.locator(".preview img");
    await expect(tile).toBeVisible();
    await expect(tile).toHaveAttribute("src", new URL(url).pathname);
    await tile.evaluate((img) => img.decode());
    expect(requests).toEqual(["image"]);
    const cache = await page.evaluate(async (url) => {
      const response = await fetch(url);
      await response.blob();
      return performance.getEntriesByName(url).at(-1).transferSize;
    }, url);
    expect(cache).toBeLessThanOrEqual(300);
    await page.evaluate(() => sessionStorage.setItem("saveData", "1"));
    requests.length = 0;
    await page.reload();
    await expect(tile).toHaveAttribute("src", /^blob:/);
    await tile.evaluate((img) => img.decode());
    expect(requests).toEqual(["fetch"]);
    await a("vault/lock", {});
    const denied = await request.get(url, { headers });
    expect(denied.status()).toBe(401);
    expect(denied.headers()["cache-control"]).toBe("no-store");
  } finally {
    await s.close();
  }
});
test("移动端个人菜单控件等高，五种语言的设置导航保持单行", async ({
  browser,
}) => {
  const s = await server(4531),
    a = client(s.base);
  const login = { username: "owner", password: password() };
  const page = await browser.newPage({
    locale: "zh-TW",
    viewport: { width: 390, height: 780 },
    hasTouch: true,
    reducedMotion: "reduce",
  });
  try {
    await a("setup", { ...login, encrypted: false, locale: "zh-TW" });
    await page.request.post(s.base + "/api/sessions", {
      headers: { "x-yochacha": "1" },
      data: await loginBody(s.base, login),
    });
    await page.goto(s.base);
    await page.locator(".toolbar .mobileOnly").first().click();
    await page.locator(".identity").click();
    const profile = page.locator(".profile");
    await expect(profile).toBeVisible();
    await expect(profile.locator(".quality-field")).toHaveCount(0);
    await expect(profile.getByRole("combobox")).toHaveCount(2);
    for (const control of await profile.getByRole("combobox").all()) {
      expect((await control.boundingBox()).height).toBeGreaterThanOrEqual(44);
    }
    for (const locale of ["zh-TW", "en-US", "ja-JP", "ko-KR", "zh-CN"]) {
      await page.request.patch(s.base + "/api/me/language", {
        headers: { "x-yochacha": "1" },
        data: { locale },
      });
      await page.goto(s.base + "/settings");
      await expect(page.locator("html")).toHaveAttribute("lang", locale);
      const tabs = page.locator(".settings-tabs");
      await expect(tabs.locator("button")).toHaveCount(5);
      for (const width of [320, 390, 768]) {
        await page.setViewportSize({ width, height: 760 });
        expect(
          await tabs.evaluate(
            (el) =>
              el.scrollWidth <= el.clientWidth + 1 &&
              new Set([...el.children].map((b) => b.offsetTop)).size === 1,
          ),
        ).toBeTruthy();
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        ).toBeTruthy();
      }
    }
  } finally {
    await page.close();
    await s.close();
  }
});

test("加密库内置回源，区分安全与非安全连接", async ({ page }) => {
  const s = await server(4532);
  const login = { username: "owner", password: password() };
  const headers = { "x-yochacha": "1" };
  try {
    await client(s.base)("setup", {
      locale: "en-US",
      ...login,
      encrypted: true,
    });
    const post = (path, data) =>
      page.request.post(s.base + "/api/" + path, { headers, data });
    expect((await post("sessions", await loginBody(s.base, login))).ok()).toBe(
      true,
    );
    const { recovery } = await (await post("vault/setup", login)).json();
    await post("vault/verify-recovery", { recovery });
    const open = async () => {
      await page.goto(s.base + "/settings");
      await page.locator(".settings-tabs button").last().click();
      await expect(page.getByText(/已内置回源服务/)).toBeVisible();
      await expect(page.getByPlaceholder("cdn.example.com")).toBeEditable();
      await expect(page.getByPlaceholder("origin.example.com")).toBeEditable();
    };
    await open();
    await expect(page.getByText(/当前连接无法启动 CDN 解密/)).toHaveCount(0);
    await page.getByPlaceholder("cdn.example.com").fill("CDN.example.com/");
    await page
      .getByPlaceholder("origin.example.com")
      .fill("origin.example.com");
    await page.locator("input[type=password]").fill(login.password);
    await page.getByRole("button", { name: "保存配置" }).click();
    await expect(page.getByPlaceholder("cdn.example.com")).toHaveValue(
      "https://cdn.example.com",
    );
    await expect(page.getByRole("button", { name: "测试连接" })).toBeEnabled();
    await page.addInitScript(() =>
      Object.defineProperty(window, "isSecureContext", { value: false }),
    );
    await open();
    await expect(page.getByText(/当前连接无法启动 CDN 解密/)).toBeVisible();
    await expect(page.locator("input[type=password]")).toBeDisabled();
    await page.setViewportSize({ width: 320, height: 740 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBeTruthy();
  } finally {
    await s.close();
  }
});
