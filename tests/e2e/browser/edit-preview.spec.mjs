import { test, expect } from "@playwright/test";
import { client, server, fixture, password } from "../support/api.mjs";
test.use({ hasTouch: true, reducedMotion: "no-preference" });
test("编辑页关闭视频预览保留草稿、已选项目和路由", async ({
  page,
  browserName,
}) => {
  const s = await server(
    { chromium: 4404, webkit: 4405, firefox: 4406 }[browserName],
  );
  const a = client(s.base),
    login = { username: "studio", password: password() };
  const button = (name) =>
    page.getByRole("button", { name, exact: true }).first();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (msg) => {
    if (msg.type() === "error" && msg.text().includes("TypeError"))
      errors.push(msg.text());
  });
  try {
    await a("setup", { ...login, token: s.token, encrypted: false });
    await a("sessions", login);
    const batch = await a("imports", {
      request: password(),
      items: [
        { name: "沿途.mp4", kind: "video", group: "new:光影" },
        { name: "清晨.png", kind: "image", group: "new:光影" },
      ],
    });
    for (const [i, id] of batch.items.entries())
      await a(
        "imports/" + batch.id + "/items/" + id,
        fixture(i === 0, true),
        "PUT",
      );
    await a("imports/" + batch.id + "/commit", {});
    const path = "collections/" + (await a("collections")).items[0].id;
    const url = s.base + "/" + path + "/edit";
    const media = url + "?media=" + batch.items[0];
    await expect
      .poll(
        async () =>
          (await a("assets/" + batch.items[0] + "/playback")).items.map(
            (v) => v.purpose,
          ),
        { timeout: 45000 },
      )
      .toContain("av1");
    await page.goto(url);
    await page.getByLabel("用户名", { exact: true }).fill(login.username);
    await page.getByLabel("密码", { exact: true }).fill(login.password);
    await button("登录").click();
    const viewer = page.locator(".viewer"),
      video = viewer.locator("video"),
      close = button("关闭预览");
    async function closed() {
      await expect(viewer).toHaveCount(0, { timeout: 3000 });
      await expect(page).toHaveURL(url);
      expect(await page.evaluate(() => document.body.style.overflow)).not.toBe(
        "hidden",
      );
    }
    await page.locator(".sort-handle").first().click();
    await expect(page).toHaveURL(media);
    await expect
      .poll(() => video.evaluate((v) => v.readyState))
      .toBeGreaterThanOrEqual(2);
    const player = await video.elementHandle();
    await close.click();
    await closed();
    expect(
      await player.evaluate((v) => v.paused && !v.hasAttribute("src")),
    ).toBe(true);
    const title = page.getByLabel("名称", { exact: true });
    await title.fill("新草稿");
    const pick = page.locator(".pick").first();
    await pick.click();
    await page.locator(".peek").first().click();
    await expect
      .poll(() => video.evaluate((v) => v.readyState))
      .toBeGreaterThanOrEqual(2);
    const firstCodec = await video.elementHandle();
    await firstCodec.evaluate((v) => {
      v.pause();
      v.currentTime = 0.4;
    });
    await viewer
      .getByRole("button", { name: /^(AV1|H\.264|ORIGINAL)$/ })
      .click();
    await expect
      .poll(() => video.evaluate((v) => v.readyState))
      .toBeGreaterThanOrEqual(2);
    expect(await firstCodec.evaluate((v) => !v.hasAttribute("src"))).toBe(true);
    await expect(video).toHaveJSProperty("paused", true);
    await expect
      .poll(() => video.evaluate((v) => v.currentTime))
      .toBeCloseTo(0.4, 1);
    await close.tap();
    await closed();
    await expect(pick).toHaveAttribute("aria-checked", "true");
    await expect(title).toHaveValue("新草稿");
    await title.fill("光影");
    await page.setViewportSize({ width: 390, height: 820 });
    await page.goto(media);
    await expect(video).toBeVisible();
    await close.tap();
    await closed();
    expect(errors).toEqual([]);
  } finally {
    await s.close();
  }
});
