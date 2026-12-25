import { test, expect } from "@playwright/test";
import {
  loginBody,
  server,
  client,
  password,
  fixture,
} from "../support/api.mjs";
test("混合导入按内容识别、移动端参数校验和偏好回填", async ({ page }) => {
  const s = await server(4448),
    a = client(s.base),
    login = { username: "studio", password: password() };
  try {
    await a("setup", { locale: "en-US", ...login, encrypted: false });
    await a("sessions", login);
    await page.request.post(s.base + "/api/sessions", {
      headers: { "x-yochacha": "1" },
      data: await loginBody(s.base, login),
    });
    await page.goto(s.base);
    const button = (name) =>
      page.getByRole("button", { name, exact: true }).first();
    const files = page.locator("input[type=file]:not([webkitdirectory])");
    await button("导入").click();
    const image = {
      name: "image.avif",
      mimeType: "image/avif",
      buffer: fixture(),
    };
    await files.setInputFiles([
      image,
      { name: "clip.mp4", mimeType: "video/mp4", buffer: fixture(true) },
    ]);
    await expect(page.getByText("PNG × 1", { exact: false })).toBeVisible();
    for (const name of ["原图", "原文件"])
      await expect(button(name)).toHaveAttribute("aria-pressed", "true");
    await button("WebP").click();
    await button("H.264").click();
    const sections = page.locator(".options");
    await sections.first().locator("summary").click();
    const choose = (scope, name) =>
      scope.getByRole("combobox", { name, exact: true }).click();
    await button("AVIF").click();
    await expect(sections.first().getByText(/速度优先 · 4:2:0/)).toBeVisible();
    await choose(sections.first(), "大图编码");
    await page.getByRole("option", { name: "色彩优先 · 4:4:4" }).click();
    await expect(
      sections.first().locator("small").filter({ hasText: "色彩优先" }),
    ).toBeVisible();
    await button("WebP").click();
    await expect(
      sections.first().getByRole("combobox", { name: "大图编码" }),
    ).toHaveCount(0);
    await choose(sections.first(), "最大宽度");
    await page.getByRole("option", { name: "自定义", exact: true }).click();
    const width = page.getByLabel("自定义宽度");
    await width.fill("0");
    await expect(button("导入 2 项")).toBeDisabled();
    await width.fill("300");
    await sections.first().getByRole("checkbox").check();
    await sections.last().locator("summary").click();
    await choose(sections.last(), "最大分辨率");
    await page.getByRole("option", { name: "1080p", exact: true }).click();
    await choose(sections.last(), "画质");
    await page.getByRole("option", { name: "高画质", exact: true }).click();
    const modal = page.getByRole("dialog");
    for (const width of [1280, 430, 375, 320]) {
      await page.setViewportSize({ width, height: width > 500 ? 940 : 680 });
      expect(
        await modal.evaluate((m) => m.scrollWidth - m.clientWidth),
      ).toBeLessThanOrEqual(1);
      await expect(button("导入 2 项")).toBeInViewport();
      if (process.env.YO_IMPORT_SCREENSHOTS)
        await page.screenshot({ path: "/tmp/y-import-" + width + ".png" });
    }
    await page.route(
      "**/api/imports",
      (route) =>
        route.fulfill({
          status: 400,
          json: { message: "名称无效" },
        }),
      { times: 1 },
    );
    await button("导入 2 项").click();
    await expect(modal.getByText("名称无效")).toBeVisible();
    await expect(button("导入 2 项")).toBeEnabled();
    await expect(width).toHaveValue("300");
    await button("导入 2 项").click();
    await expect(modal).toHaveCount(0);
    const settings = (await a("status")).processing;
    expect(settings.image).toMatchObject({
      format: "webp",
      maxWidth: 300,
      quality: 85,
    });
    expect(settings.video).toMatchObject({
      format: "h264",
      resolution: 1080,
      quality: "high",
    });
    await page.setViewportSize({ width: 1280, height: 820 });
    const recipient = { username: "guest", password: password() };
    const guest = client(s.base);
    await a("admin/users", recipient);
    await guest("sessions", recipient);
    await guest("me/password", { password: password() });
    const album = await a("collections", { title: "公开测试" });
    await a("collections/" + album.id + "/shares", {
      username: recipient.username,
    });
    const findPhoto = async () =>
      (await a("gallery?view=assets")).items.find((c) => c.kind === "image");
    await expect.poll(async () => (await findPhoto())?.mainImage).toBeTruthy();
    const card = await findPhoto();
    const webp = await a("assets/" + card.id + "/variants/" + card.mainImage);
    await page.reload();
    await button("导入").click();
    await files.setInputFiles([
      image,
      { name: "renamed.jpg", mimeType: "image/jpeg", buffer: webp },
    ]);
    await expect(button("WebP")).toHaveAttribute("aria-pressed", "true");
    await expect(button("H.264")).toHaveCount(0);
    await expect(modal.getByText(/同格式的图片也会重新编码/)).toBeVisible();
    await sections.first().locator("summary").click();
    await sections.first().getByRole("checkbox").uncheck();
    await expect(modal.getByText(/不重复压缩/)).toBeVisible();
    await page.getByLabel("分组方式").click();
    await page.getByRole("option", { name: /公开测试/ }).click();
    await page.setViewportSize({ width: 320, height: 660 });
    await expect(modal.locator(".audience")).toContainText(/已共享给\s*1\s*人/);
    await expect(modal.locator(".audience")).toBeInViewport();
    await button("取消导入").click();
    expect((await a("status")).processing).toEqual(settings);
    const interrupted = await a("imports", {
      request: password(),
      items: [
        { kind: "image", name: "test.png", group: "existing:" + album.id },
      ],
      processing: { image: { format: "webp" } },
    });
    await a(
      "imports/" + interrupted.id + "/items/" + interrupted.items[0],
      image.buffer.subarray(0, 20),
      "PUT",
    );
    await page.setViewportSize({ width: 1280, height: 820 });
    await button("处理任务").click();
    await modal
      .locator(".task-tabs button")
      .filter({ hasText: "待补传" })
      .click();
    await expect(modal.getByText(/已共享给\s*1\s*人/)).toBeVisible();
    await button("完成这批导入").click();
    await modal.locator(".batch-row").filter({ hasText: "test.png" }).click();
    await expect(button("放弃此文件")).toBeVisible();
    await button("放弃此文件").click();
    const review = page.getByRole("alertdialog");
    await expect(review).toContainText("test.png");
    await expect(review.getByText(/将永久删除此项未发布/)).toBeVisible();
    await review.getByRole("button", { name: "永久删除" }).click();
    await expect(review).toHaveCount(0);
    await expect(modal.getByText("test.png", { exact: true })).toHaveCount(0);
    expect(
      (await a("jobs?batch=" + interrupted.id)).items.some(
        (j) => j.id === interrupted.items[0],
      ),
    ).toBe(false);
  } finally {
    await s.close();
  }
});
