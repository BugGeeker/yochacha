import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import {
  loginBody,
  server,
  client,
  password,
  publishedBatch,
} from "../support/api.mjs";

function sample(video) {
  return execFileSync("ffmpeg", [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "color=c=0xd69e77:s=640x360:d=10:r=30,drawbox=x=0:y=0:w=100:h=360:color=gray:t=fill",
    ...(video
      ? [
          "-c:v",
          "libx264",
          "-pix_fmt",
          "yuv420p",
          "-movflags",
          "frag_keyframe+empty_moov",
          "-f",
          "mp4",
        ]
      : ["-frames:v", "1", "-c:v", "png", "-f", "image2pipe"]),
    "pipe:1",
  ]);
}

test("按账号选择肤色，阅读与预览共用预设，视频调色失败后继续播放", async ({
  page,
  browserName,
}) => {
  const s = await server(0);
  try {
    const a = client(s.base),
      login = { username: "tones", password: password() };
    await a("setup", { ...login, encrypted: false, locale: "zh-CN" });
    await a("sessions", login);
    await a("me/skin-tone", { skinTone: "unknown" }, "PATCH", 422);
    await a("me/skin-tone", { skinTone: "peach", id: "other" }, "PATCH", 422);
    expect((await a("status")).skinTone).toBe("off");
    const batch = await a("imports", {
      request: password(),
      processing: {},
      items: ["video", "image"].map((kind, i) => ({
        kind,
        name: i ? "skin.png" : "movie.mp4",
        group: "new:色卡",
      })),
    });
    for (const [i, id] of batch.items.entries())
      await a("imports/" + batch.id + "/items/" + id, sample(!i), "PUT");
    await a("imports/" + batch.id + "/commit", {});
    await publishedBatch(a, batch);
    const path =
      s.base + "/collections/" + (await a("collections")).items[0].id;
    await page.request.post(s.base + "/api/sessions", {
      headers: { "x-yochacha": "1" },
      data: await loginBody(s.base, login),
    });
    await page.goto(path);
    const choice = page.locator(".skin-tone [role=combobox]:visible");
    const menu = page.locator("button.identity:visible");
    const photo = page.locator(".read-image");
    const labels = {
      off: "不启用",
      natural: "自然红润",
      peach: "蜜桃粉润",
      sakura: "樱花粉嫩",
    };
    await menu.click();
    await expect(choice).toContainText(labels.off);
    await expect(
      page.locator("canvas.tone-image, canvas.tone-video"),
    ).toHaveCount(0);
    await choice.click();
    await expect(page.getByRole("option")).toHaveText(Object.values(labels));
    await page.keyboard.press("Escape");
    const select = async (value) => {
      await choice.click();
      await page
        .getByRole("option", { name: labels[value], exact: true })
        .click();
      await expect.poll(async () => (await a("status")).skinTone).toBe(value);
    };
    await select("peach");
    await page.reload();
    await menu.click();
    await expect(choice).toContainText(labels.peach);
    await select("off");
    await page.reload();
    await menu.click();
    await expect(choice).toContainText(labels.off);
    await photo.scrollIntoViewIfNeeded();
    await expect(photo.locator("img")).toBeVisible();
    await expect(page.locator("canvas.tone-image")).toHaveCount(0);
    const supported = await page.evaluate(
      () => !!document.createElement("canvas").getContext("webgl"),
    );
    if (!supported) {
      await select("peach");
      await expect(photo.locator("img")).toHaveCSS("opacity", "1");
      await expect(photo.locator("canvas")).toHaveCount(0);
      return;
    }
    const pixel = async (x) =>
      photo
        .locator("canvas")
        .evaluate(
          (el, x) =>
            Array.from(el.getContext("2d").getImageData(x, 160, 1, 1).data),
          x,
        );
    await select("natural");
    const natural = await pixel(320);
    await select("peach");
    const peach = await pixel(320),
      neutral = await pixel(40);
    await select("sakura");
    const sakura = await pixel(320);
    expect(natural[2]).toBeLessThan(peach[2]);
    expect(peach[2]).toBeLessThan(sakura[2]);
    expect(peach[0]).toBeGreaterThan(218);
    expect(
      Math.max(...neutral.slice(0, 3)) - Math.min(...neutral.slice(0, 3)),
    ).toBeLessThan(4);
    await menu.click();
    await photo.click();
    await expect(page.locator(".frame .tone-image")).toBeVisible();
    await expect(page.locator(".frame img")).toHaveAttribute("data-toned", "");
    await page.locator(".frame img").click();
    await expect(page.locator(".frame.zoom .tone-image")).toBeVisible();
    await page.getByRole("button", { name: "关闭预览" }).click();
    const stage = page.locator(".video-stage");
    await stage.scrollIntoViewIfNeeded();
    await expect(stage.locator(".tone-image")).toBeVisible();
    if (
      browserName === "firefox" ||
      !(await page.evaluate(
        () => "requestVideoFrameCallback" in HTMLVideoElement.prototype,
      ))
    )
      return;
    await stage.locator(".read-play").click();
    const video = stage.locator("video"),
      layer = stage.locator(".tone-video");
    await expect(layer).toBeVisible();
    await expect(video).toHaveJSProperty("controls", true);
    await expect(layer).toHaveCSS("pointer-events", "none");
    await video.evaluate((v) => {
      v.currentTime = 2;
      v.muted = true;
    });
    await expect
      .poll(() => video.evaluate((v) => v.currentTime))
      .toBeGreaterThan(2.1);
    await video.evaluate((v) =>
      v.dispatchEvent(new Event("webkitbeginfullscreen")),
    );
    await expect(layer).toHaveCount(0);
    await video.evaluate((v) =>
      v.dispatchEvent(new Event("webkitendfullscreen")),
    );
    await expect(layer).toBeVisible();
    if (browserName !== "chromium") return;
    await video.evaluate((v) => {
      Object.defineProperty(v, "webkitPresentationMode", {
        configurable: true,
        value: "picture-in-picture",
      });
      v.dispatchEvent(new Event("webkitpresentationmodechanged"));
    });
    await expect(layer).toHaveCount(0);
    await video.evaluate((v) => {
      delete v.webkitPresentationMode;
      v.dispatchEvent(new Event("webkitpresentationmodechanged"));
    });
    await expect(layer).toBeVisible();
    await layer.evaluate((c) =>
      c.getContext("webgl").getExtension("WEBGL_lose_context").loseContext(),
    );
    await expect(layer).toHaveCount(0);
    await expect
      .poll(() => video.evaluate((v) => v.currentTime))
      .toBeGreaterThan(2.5);
    await expect(video).toHaveJSProperty("muted", true);
    expect((await a("status")).skinTone).toBe("sakura");
    await page.locator(".video-expand").first().click();
    await expect(page.locator(".frame .tone-video")).toBeVisible();
    const expanded = page.locator(".frame video");
    await expanded.evaluate((v) => {
      v.muted = true;
      v.requestVideoFrameCallback = () => 0;
      return v.play();
    });
    await expect(page.locator(".frame .tone-video")).toHaveCount(0);
    await expect(expanded).toHaveJSProperty("paused", false);
    await page.getByRole("button", { name: "关闭预览" }).click();
    await page.addInitScript(() => {
      const original = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (type, ...args) {
        return type === "webgl" ? null : original.call(this, type, ...args);
      };
    });
    await page.goto(path);
    await stage.locator(".read-play").click();
    await expect
      .poll(() => video.evaluate((v) => v.currentTime))
      .toBeGreaterThan(0.2);
    await expect(layer).toHaveCount(0);
    await photo.scrollIntoViewIfNeeded();
    await expect(photo.locator("img")).toHaveCSS("opacity", "1");
    await expect(photo.locator("canvas")).toHaveCount(0);
    expect((await a("status")).skinTone).toBe("sakura");
  } finally {
    await s.close();
  }
});
