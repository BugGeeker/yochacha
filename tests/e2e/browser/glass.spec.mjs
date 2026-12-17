import { expect, test } from "@playwright/test";
import { client, loginBody, password, server } from "../support/api.mjs";

test("画廊工具栏保持分组，导入无框，高对比度下浮层使用实色", async ({
  page,
  browserName,
}) => {
  const s = await server(0);
  try {
    const account = { username: "curator", password: password() };
    const headers = { "x-yochacha": "1" };
    await client(s.base)("setup", {
      ...account,
      locale: "zh-CN",
      encrypted: false,
    });
    await page.request.post(s.base + "/api/sessions", {
      headers,
      data: await loginBody(s.base, account),
    });
    const controls = page.locator(".view-controls");
    const upload = page.locator(".import-trigger");
    const bar = page.locator(".toolbar");
    for (const locale of ["en-US", "ja-JP", "zh-CN"]) {
      const saved = await page.request.patch(s.base + "/api/me/language", {
        headers,
        data: { locale },
      });
      expect(saved.ok()).toBeTruthy();
      await page.goto(s.base + "/media?view=grid");
      await expect(page.locator("html")).toHaveAttribute("lang", locale);
      await expect(controls.locator("button")).toHaveCount(3);
      for (const width of [320, 390, 870, 871, 1160]) {
        await page.setViewportSize({ width, height: 760 });
        const layout = await controls.evaluate((group) => {
          const buttons = Array.from(
            group.querySelectorAll("button"),
            (button) => button.getBoundingClientRect(),
          );
          return {
            oneLine: buttons.every(
              (rect) =>
                Math.abs(
                  rect.y +
                    rect.height / 2 -
                    (buttons[0].y + buttons[0].height / 2),
                ) < 1,
            ),
            fits:
              document.documentElement.scrollWidth <= innerWidth &&
              group.scrollWidth <= group.clientWidth + 1,
            touch:
              innerWidth > 870 ||
              buttons.every((rect) => rect.width >= 44 && rect.height >= 44),
          };
        });
        expect(layout, locale + " " + width).toEqual({
          oneLine: true,
          fits: true,
          touch: true,
        });
      }
    }
    await expect(upload).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(upload).toHaveCSS("border-top-color", "rgba(0, 0, 0, 0)");
    await expect(upload).toHaveCSS("box-shadow", "none");
    await expect(upload).toHaveCSS("color", "rgb(255, 255, 255)");
    await expect(bar).toHaveCSS("background-color", "rgba(24, 29, 38, 0.62)");
    await expect(bar).toHaveCSS("backdrop-filter", /blur\(22px\)/);
    await upload.press("Enter");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveCSS("background-color", "rgb(28, 29, 33)");
    await expect(dialog).toHaveCSS("background-image", "none");
    await expect(dialog).toHaveCSS("backdrop-filter", "none");
    await expect(page.locator(".backdrop")).toHaveCSS(
      "backdrop-filter",
      "none",
    );
    if (browserName === "chromium") {
      await page.emulateMedia({ contrast: "more" });
      await expect(bar).toHaveCSS("background-color", "rgb(32, 35, 43)");
      await expect(bar).toHaveCSS("backdrop-filter", "none");
      await expect(dialog).toHaveCSS("background-color", "rgb(28, 29, 33)");
    }
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(upload).toBeFocused();
  } finally {
    await s.close();
  }
});
