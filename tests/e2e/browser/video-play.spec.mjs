import { test, expect } from "@playwright/test";
import { join } from "node:path";
import {
  server,
  client,
  fixture,
  importFile,
  password,
} from "../support/api.mjs";

test.use({
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  reducedMotion: "no-preference",
});

test("连续阅读的触屏播放图标、缓冲和重试", async ({ page, browserName }) => {
  const s = await server(
    { chromium: 4427, webkit: 4428, firefox: 4429 }[browserName],
  );
  try {
    const a = client(s.base),
      login = { username: "studio", password: password() };
    await a("setup", { locale: "en-US", ...login, encrypted: false });
    await a("sessions", login);
    const title = "光影练习.第二期 · 沿着海岸线从清晨走到傍晚的漫长夏日";
    const source = fixture(true, true);
    const id = await importFile(a, source, title + ".mp4", "new:光影", "video");
    const path = "collections/" + (await a("collections")).items[0].id;
    await expect
      .poll(async () => (await a(path)).items[0].thumbnail, { timeout: 50000 })
      .toBeTruthy();
    const url = s.base + "/" + path;
    await page.goto(url);
    await page.getByLabel("用户名", { exact: true }).fill(login.username);
    await page.getByLabel("密码", { exact: true }).fill(login.password);
    await page.getByRole("button", { name: "登录", exact: true }).click();
    const sheet = page.locator(".sheet"),
      play = sheet.locator(".read-play"),
      disc = play.locator(".disc"),
      poster = sheet.locator(".video-poster"),
      video = sheet.locator("video");
    await expect(play).toHaveAttribute("data-state", "ready");
    await expect(play).toHaveAccessibleName("播放 " + title);
    await expect(play).toHaveText("");
    const caption = sheet.locator(".video-caption");
    await expect(caption.locator("bdi")).toHaveCount(0);
    await expect(caption.locator(".video-duration")).toHaveText("00:02");
    const like = caption.getByRole("button", { name: "喜欢", exact: true });
    await like.tap();
    await expect(
      caption.getByRole("button", { name: "取消喜欢" }),
    ).toBeEnabled();
    await expect(
      page
        .locator(".gallery-heading")
        .getByRole("button", { name: "喜欢", exact: true }),
    ).toHaveAttribute("aria-pressed", "false");
    await expect(video).toHaveJSProperty("paused", true);
    for (const [width, height] of [
      [320, 568],
      [390, 844],
      [844, 390],
      [1280, 800],
    ]) {
      await page.setViewportSize({ width, height });
      await sheet.scrollIntoViewIfNeeded();
      await expect(play).toHaveCSS("opacity", "1");
      await expect(disc).toHaveCSS("transform", "none");
      const box = await sheet.boundingBox(),
        circle = await disc.boundingBox();
      expect(circle.width).toBeGreaterThanOrEqual(60);
      expect(circle.width).toBeLessThanOrEqual(92);
      expect(circle.height).toBeCloseTo(circle.width, 0);
      expect(circle.x + circle.width / 2).toBeCloseTo(box.x + box.width / 2, 0);
      expect(circle.y + circle.height / 2).toBeCloseTo(
        box.y + box.height / 2,
        0,
      );
      if (width === 320) {
        await expect(caption.locator(".video-duration")).toBeInViewport({
          ratio: 1,
        });
      }
      if (process.env.YO_LAYOUT)
        await sheet.screenshot({
          path: join(process.env.YO_LAYOUT, "play-" + width + ".png"),
        });
    }
    if (browserName === "chromium") {
      const desktop = await page
        .context()
        .browser()
        .newPage({
          hasTouch: false,
          storageState: await page.context().storageState(),
          reducedMotion: "no-preference",
        });
      try {
        await desktop.goto(url);
        const cover = desktop.locator(".video-poster");
        await expect(cover).toHaveCSS("transform", "none");
        await desktop.locator(".disc").hover();
        await expect.poll(() => scale(cover)).toBeGreaterThan(1.03);
        await expect
          .poll(() => scale(desktop.locator(".disc")))
          .toBeGreaterThan(1.05);
        await desktop.mouse.move(1, 1);
        await expect(cover).toHaveCSS("transform", "none");
      } finally {
        await desktop.close();
      }
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(poster).toHaveCSS("opacity", "1");
    if (browserName === "chromium") {
      const session = await page.context().newCDPSession(page);
      await disc.scrollIntoViewIfNeeded();
      const box = await disc.boundingBox();
      await session.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }],
      });
      await expect
        .poll(() => scale(poster), { timeout: 2000 })
        .toBeGreaterThan(1.05);
      await expect
        .poll(() => scale(disc), { timeout: 2000 })
        .toBeLessThan(0.95);
      await session.send("Input.dispatchTouchEvent", {
        type: "touchCancel",
        touchPoints: [],
      });
      await expect(poster).toHaveCSS("transform", "none");
      await expect(video).toHaveJSProperty("paused", true);
    }
    await play.tap();
    await expect(play).toHaveAttribute("data-state", "playing");
    await expect(sheet.locator(".favorite-actions")).toHaveCount(0);
    await expect(play).toHaveCSS("opacity", "0");
    await expect(poster).toHaveCSS("opacity", "0");
    await expect(caption).toHaveCSS("opacity", "0");
    await caption.evaluate((el) => {
      el.addEventListener("transitionrun", (event) => {
        if (event.target === el)
          el.dataset[event.propertyName] = el.getAttribute("aria-hidden");
      });
    });
    await video.evaluate((v) => v.pause());
    await expect(play).toHaveAttribute("data-state", "paused");
    await expect(poster).toHaveCSS("opacity", "0");
    await expect(caption).toHaveAttribute("data-opacity", "false");
    await expect(caption).toHaveAttribute("data-transform", "false");
    await expect(caption).toHaveCSS("opacity", "1");
    await expect(caption).toHaveCSS("transform", "none");
    await expect(play).toHaveCSS("opacity", "1");
    expect(
      await video.evaluate((v) => {
        const box = v.getBoundingClientRect();
        return document.elementFromPoint(box.left + 20, box.bottom - 15) === v;
      }),
    ).toBe(true);
    await disc.tap();
    await expect(play).toHaveAttribute("data-state", "playing");
    await expect(caption).toHaveAttribute("data-opacity", "true");
    await expect(caption).toHaveAttribute("data-transform", "true");
    await expect(caption).toHaveCSS("opacity", "0");
    await expect(play).toHaveAttribute("data-state", "ended");
    await expect(caption).toHaveCSS("opacity", "1");
    await expect(poster).toHaveCSS("opacity", "1");
    await expect(
      caption.getByRole("button", { name: "取消喜欢" }),
    ).toHaveAttribute("aria-pressed", "true");

    let failures = 0;
    let release;
    const held = new Promise((resolve) => {
      release = resolve;
    });
    await page.route(
      "**/assets/" + id + "/playback*",
      async (route) => {
        failures++;
        await held;
        await route.fulfill({ status: 503, json: { message: "暂时不可用" } });
      },
      { times: 4 },
    );
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(play).toHaveAttribute("data-state", "loading");
    await expect(play).toBeDisabled();
    const animation = () =>
      disc.evaluate((el) => getComputedStyle(el, "::after").animationName);
    await expect.poll(animation).toContain("buffering");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect.poll(animation).toBe("none");
    await expect(poster).toHaveCSS("transform", "none");
    release();
    await expect(play).toHaveAccessibleName("重试播放 " + title);
    expect(failures).toBe(4);
    await expect(play).toHaveText("");
    await play.tap();
    await expect(play).toHaveAttribute("data-state", "playing");
    // Simulate a browser with no decoder for the only published file.
    await video.evaluate((v) => {
      Object.defineProperty(v, "error", {
        value: { code: 4 },
        configurable: true,
      });
      v.dispatchEvent(new Event("error"));
    });
    await expect(sheet.getByRole("alert")).toContainText("当前设备无法播放");
    const pending = page.waitForEvent("download");
    await sheet.getByRole("button", { name: "下载视频" }).click();
    const download = await pending;
    expect(download.suggestedFilename()).toBe(title + ".mp4");
    const { readFile } = await import("node:fs/promises");
    expect((await readFile(await download.path())).equals(source)).toBe(true);
    await page.getByRole("button", { name: "缩略图" }).tap();
    const tile = page.locator(".tile");
    await tile.getByRole("button", { name: "取消喜欢" }).tap();
    await expect(
      tile.getByRole("button", { name: "喜欢", exact: true }),
    ).toBeEnabled();
    await tile.getByRole("button", { name: "收藏到收藏夹" }).tap();
    const dialog = page.locator(".favorite-dialog");
    await expect(dialog).toContainText(title);
    await dialog.getByRole("button", { name: "取消" }).tap();
    await expect(page.locator("dialog.viewer")).toHaveCount(0);
    if (process.env.YO_LAYOUT)
      await page.screenshot({
        path: join(process.env.YO_LAYOUT, "video-tile.png"),
      });
  } finally {
    await s.close();
  }
});

function scale(locator) {
  return locator.evaluate(
    (el) =>
      new DOMMatrixReadOnly(
        getComputedStyle(el).transform === "none"
          ? undefined
          : getComputedStyle(el).transform,
      ).a,
  );
}
