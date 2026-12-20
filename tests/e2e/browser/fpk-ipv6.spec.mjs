import { expect, test } from "@playwright/test";
import { client, loginBody, password, server } from "../support/api.mjs";

test("私匣仅在 FPK 管理员未勾选 IPv6 时提示", async ({ page }, info) => {
  const original = process.env;
  process.env = { ...original, YOCHACHA_FPK: "1", YOCHACHA_FPK_IPV6: "0" };
  let s;
  try {
    s = await server(0);
    const account = { username: "curator", password: password() };
    await client(s.base)("setup", {
      ...account,
      locale: "zh-CN",
      encrypted: false,
    });
    const login = await page.request.post(s.base + "/api/sessions", {
      headers: { "x-yochacha": "1" },
      data: await loginBody(s.base, account),
    });
    expect(login.ok()).toBeTruthy();
    const warning = page
      .getByRole("alert")
      .filter({ hasText: "监听 IPv6 网络" });
    for (const [name, path] of [
      ["home", "/"],
      ["settings", "/settings"],
    ]) {
      await page.goto(s.base + path);
      await expect(warning).toBeVisible();
      for (const width of [1200, 390]) {
        await page.setViewportSize({ width, height: 840 });
        await expect(warning).toBeInViewport();
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth),
        ).toBeLessThanOrEqual(width);
        await page.screenshot({
          path: info.outputPath(name + "-" + width + ".png"),
          animations: "disabled",
        });
      }
    }
    await page.goto("about:blank");
    // The test server binds IPv4 even when IPv6 is requested.
    process.env.YOCHACHA_FPK_IPV6 = "1";
    await s.restart();
    for (const path of ["/", "/settings"]) {
      await page.goto(s.base + path);
      await expect(
        page.locator(path === "/" ? ".toolbar" : ".settings-tabs"),
      ).toBeVisible();
      await expect(warning).toHaveCount(0);
    }
  } finally {
    process.env = original;
    await s?.close();
  }
});
