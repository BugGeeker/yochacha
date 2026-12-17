import { expect, test } from "@playwright/test";
import { join } from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import { client, password, server } from "../support/api.mjs";

test("管理员设置页展示缓存的正式版，五语可读且动效只播放一次", async ({
  page,
  browserName,
}) => {
  const s = await server(0);
  const repo = "https://github.com/kci-lnk/yochacha";
  const user = { username: "owner", password: password() };
  const headers = { "x-yochacha": "1" };
  const login = async () => {
    await page.goto(s.base);
    await page.getByLabel("用户名", { exact: true }).fill(user.username);
    await page.getByLabel("密码", { exact: true }).fill(user.password);
    await page.getByRole("button", { name: "登录", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "设置", exact: true }),
    ).toBeVisible();
  };
  try {
    const anonymous = client(s.base);
    await anonymous("setup", { ...user, encrypted: false, locale: "zh-CN" });
    await login();
    const status = await (
      await page.request.get(s.base + "/api/status")
    ).json();
    const footer = page.locator(".release-footer");
    const project = footer.locator(".project a");
    const release = footer.locator(".release");
    await page.goto(s.base + "/settings");
    await expect(project).toHaveAttribute("href", repo);
    const form = page.locator("form.preferences");
    await expect(form).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(form).toHaveCSS("border-top-width", "0px");
    await expect(form).toHaveCSS("padding-inline-start", "0px");
    await expect(page.locator(".settings-tabs")).toHaveCSS(
      "box-shadow",
      "none",
    );
    await expect(footer).toContainText("v" + status.version);
    await expect(release).toHaveCount(0);

    // An optional cache read must not replace the page with a session error.
    await page.goto(s.base);
    const settings = page.getByRole("button", { name: "设置", exact: true });
    await expect(settings).toBeVisible();
    await page.route(
      "**/api/status",
      (route) => route.fulfill({ status: 503 }),
      { times: 1 },
    );
    const failedRead = page.waitForResponse("**/api/status");
    await settings.click();
    expect((await failedRead).status()).toBe(503);
    await expect(project).toBeVisible();

    await page.goto("about:blank");
    await s.stop();
    const cache = join(s.data, "release-check.json");
    const tag = "v1234.12.345";
    const saved = JSON.stringify({
      checked_at: Math.floor(Date.now() / 1000),
      tag,
    });
    await writeFile(cache, saved);
    await s.restart();
    expect((await anonymous("status")).updateTag).toBeUndefined();
    await page.goto(s.base);
    await expect(settings).toBeVisible();
    // A gallery left open before the check has no update in its initial status.
    await page.route(
      "**/api/status",
      (route) => route.fulfill({ json: status }),
      {
        times: 1,
      },
    );
    await page.goto(s.base);
    await page.getByRole("button", { name: "设置", exact: true }).click();
    await expect(release).toContainText(tag);
    await page.setViewportSize({ width: 320, height: 560 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    for (const [locale, label] of [
      ["zh-CN", "发现新版本"],
      ["zh-TW", "發現新版本"],
      ["en-US", "Update available"],
      ["ja-JP", "新バージョン"],
      ["ko-KR", "새 버전 출시"],
    ]) {
      const response = await page.request.patch(s.base + "/api/me/language", {
        headers,
        data: { locale },
      });
      expect(response.ok()).toBeTruthy();
      await page.goto(s.base + "/settings");
      await expect(release).toHaveAttribute(
        "href",
        repo + "/releases/tag/" + tag,
      );
      await expect(release).toHaveAccessibleName(new RegExp(label + " " + tag));
      await release.scrollIntoViewIfNeeded();
      await expect(release).not.toHaveClass(/shine/);
      expect(
        await release.evaluate(
          (el) =>
            el.scrollWidth <= el.clientWidth &&
            document.body.scrollWidth <= innerWidth,
        ),
      ).toBeTruthy();
    }
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.setViewportSize({ width: 1140, height: 540 });
    await page.goto(s.base + "/settings");
    await expect(release).not.toBeInViewport();
    await expect(release).not.toHaveClass(/shine/);
    await project.focus();
    // macOS WebKit uses Option+Tab to include links in keyboard navigation.
    await page.keyboard.press(
      browserName === "webkit" && process.platform === "darwin"
        ? "Alt+Tab"
        : "Tab",
    );
    await expect(release).toBeFocused();
    await expect(release).toHaveClass(/shine/);
    await release.evaluate((el) =>
      Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)),
    );
    const tabs = page.locator(".settings-tabs button");
    await expect(tabs).toHaveCount(5);
    for (const tab of await tabs.all()) {
      await tab.click();
      await release.scrollIntoViewIfNeeded();
      await expect(release).toBeVisible();
      expect(
        await release.evaluate((el) =>
          el
            .getAnimations({ subtree: true })
            .some((a) => a.playState === "running"),
        ),
      ).toBeFalsy();
    }
    expect(await readFile(cache, "utf8")).toBe(saved);
  } finally {
    await s.close();
  }
});
