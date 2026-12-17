import { test, expect } from "@playwright/test";
import { client, password, server } from "../support/api.mjs";

const credentials = () => ({ username: "owner", password: password() });
const artwork = /\/assets\/login-album-[\w-]+\.(webp|mp4)$/;

test("登录插画按屏宽和动态偏好加载，视频失败仍可登录", async ({ page }) => {
  const s = await server(0);
  const login = credentials();
  try {
    await client(s.base)("setup", {
      ...login,
      encrypted: false,
      locale: "zh-CN",
    });
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "connection", {
        value: { effectiveType: "4g", saveData: false },
      });
    });
    const requests = [];
    page.on("request", (r) => {
      const match = r.url().match(artwork);
      if (match) requests.push(match[1]);
    });
    await page.route("**/*.mp4", (route) => route.abort());
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(s.base);
    await page.getByLabel("用户名", { exact: true }).fill(login.username);
    await page.getByLabel("密码", { exact: true }).fill(login.password);
    expect(requests).toEqual([]);

    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1280, height: 800 });
    const form = page.locator("form.credentials");
    await expect(form).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(form).toHaveCSS("border-top-width", "0px");
    await expect(form).toHaveCSS("box-shadow", "none");
    await expect(form).toHaveCSS("padding-inline-start", "0px");
    const cover = page.locator(".album-frame img");
    await cover.evaluate((img) => img.decode());
    expect(requests).toEqual(["webp"]);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const video = page.locator(".album-frame video");
    await expect.poll(() => video.evaluate((v) => Boolean(v.error))).toBe(true);
    await expect(video).toHaveCSS("opacity", "0");
    await expect(cover).toBeVisible();
    await page.getByRole("button", { name: "登录", exact: true }).click();
    await expect(page.getByRole("button", { name: "个人菜单" })).toBeVisible();
    await expect(page.locator(".login-album")).toHaveCount(0);
  } finally {
    await s.close();
  }
});
