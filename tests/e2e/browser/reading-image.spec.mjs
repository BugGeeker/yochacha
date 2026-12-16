import { objectPath } from "../support/objects.mjs";
import { readingFixture } from "../support/reading-fixture.mjs";
import { test, expect } from "@playwright/test";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { readFile } from "node:fs/promises";
import {
  loginBody,
  server,
  client,
  importFile,
  password,
} from "../support/api.mjs";

test("加密 JPEG 自适应阅读，预览和下载保持主图", async ({
  page,
  browserName,
}) => {
  const s = await server(
    { chromium: 4457, firefox: 4458, webkit: 4459 }[browserName],
  );
  try {
    const a = client(s.base),
      login = { username: "paper", password: password() };
    await a("setup", { locale: "en-US", ...login, encrypted: true });
    await a("sessions", login);
    await a("vault/verify-recovery", await a("vault/setup", login));
    const src = execFileSync(
      "ffmpeg",
      [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=size=2400x1600,noise=alls=24:allf=u",
        "-frames:v",
        "1",
        "-q:v",
        "2",
        "-c:v",
        "mjpeg",
        "-f",
        "image2pipe",
        "pipe:1",
      ],
      { maxBuffer: 1e7 },
    );
    // 保留原件的测试路径。使用注释标记触发保守策略，不依赖外部照片。
    const jpeg = Buffer.concat([
      src.subarray(0, 2),
      Buffer.from([255, 254, 0, 13]),
      Buffer.from("ICC_PROFILE"),
      src.subarray(2),
    ]);
    expect(jpeg.length).toBeGreaterThan(524288);
    const asset = await importFile(a, jpeg, "试样.jpg", "new:试样");
    const path = "assets/" + asset;
    const original = await a(path + "/playback");
    const encrypted = await readFile(objectPath(s.data, original.id));
    expect(encrypted.includes(jpeg.subarray(0, 32))).toBe(false);
    const album = (await a("collections")).items[0];
    const card = (await a("collections/" + album.id)).items[0];
    expect(card.mainImage).toBe(original.id);
    const thumb = await a(path + "/variants/" + card.thumbnail);
    expect(thumb.length).toBeLessThan(jpeg.length);
    const reading = await a(path + "/variants/" + original.id + "?reading=960");
    expect(reading.length).toBeLessThan(jpeg.length * 0.75);
    console.log("JPEG / thumb bytes", jpeg.length, thumb.length);
    const db = new DatabaseSync(join(s.data, "library.sqlite"), {
      readOnly: true,
    });
    expect(
      db
        .prepare("SELECT purpose FROM variants WHERE asset=? ORDER BY purpose")
        .all(asset)
        .map((x) => x.purpose),
    ).toEqual(["main", "reader960", "thumb"]);
    db.close();
    const downloads = [];
    let lookups = 0;
    page.on("request", (r) => {
      if (r.url().endsWith("/" + path + "/playback")) lookups++;
    });
    page.on("response", (r) => {
      if (r.url().includes("/variants/"))
        downloads.push([
          r.url().split("/").at(-1),
          r.headers()["content-type"],
        ]);
    });
    // 对实际交给解码器的 Blob 验证摘要，不再依赖图片 URL 的后缀。
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "connection", {
        value: { effectiveType: "4g", downlink: 10, rtt: 20 },
      });
      const blobs = new Map();
      const { createObjectURL, revokeObjectURL } = URL;
      URL.createObjectURL = (blob) => {
        const url = createObjectURL.call(URL, blob);
        blobs.set(url, blob);
        return url;
      };
      URL.revokeObjectURL = (url) => {
        blobs.delete(url);
        revokeObjectURL.call(URL, url);
      };
      window.digestImage = async (img) => {
        const blob = blobs.get(img.currentSrc);
        if (!blob) return "";
        const hash = await crypto.subtle.digest(
          "SHA-256",
          await blob.arrayBuffer(),
        );
        return Array.from(new Uint8Array(hash), (b) =>
          b.toString(16).padStart(2, "0"),
        ).join("");
      };
    });
    const verifyImage = async (locator, bytes) => {
      await expect
        .poll(() => locator.evaluate((img) => window.digestImage(img)))
        .toBe(createHash("sha256").update(bytes).digest("hex"));
    };
    await page.goto(s.base + "/collections/" + album.id);
    await page.getByLabel("用户名", { exact: true }).fill(login.username);
    await page.getByLabel("密码", { exact: true }).fill(login.password);
    await page.getByRole("button", { name: "登录", exact: true }).click();
    const img = page.locator(".read-image img");
    await expect(img).toHaveJSProperty("naturalWidth", 960);
    await verifyImage(img, reading);
    expect(downloads.filter(([id]) => id === original.id)).toHaveLength(0);
    await img.click();
    const frame = page.locator(".frame img");
    await verifyImage(frame, jpeg);
    await frame.click();
    await verifyImage(page.locator(".frame.zoom img"), jpeg);
    await page.getByRole("button", { name: "关闭预览" }).click();
    await verifyImage(img, reading);
    expect(
      downloads.filter(([id]) => id === original.id + "?reading=960"),
    ).toHaveLength(1);
    expect(downloads.filter(([id]) => id === original.id)).toHaveLength(1);
    expect(lookups).toBe(1);
    await page.locator(".gallery-heading .view-switch button").nth(1).click();
    const tile = page.locator(".wall .tile img").first();
    await expect(tile).toHaveAttribute(
      "src",
      new RegExp("/variants/" + card.thumbnail + "$"),
    );
    await tile.evaluate((img) => img.decode());
    expect((await a(path + "/variants/" + original.id)).equals(jpeg)).toBe(
      true,
    );
  } finally {
    await s.close();
  }
});

test.describe("高像素密度屏幕", () => {
  test.use({ deviceScaleFactor: 2, viewport: { width: 400, height: 800 } });
  test("窗口宽度跨过阅读图阈值时切换主图，灯箱始终读取主图", async ({
    page,
  }) => {
    const s = await server(0);
    try {
      const a = client(s.base);
      const login = { username: "reader", password: password() };
      await a("setup", { locale: "zh-CN", ...login, encrypted: false });
      await a("sessions", login);
      const jpeg = readingFixture();
      await importFile(a, jpeg, "image.jpg", "new:screen");
      const album = (await a("collections")).items[0];
      await page.request.post(s.base + "/api/sessions", {
        headers: { "x-yochacha": "1" },
        data: await loginBody(s.base, login),
      });
      await page.goto(s.base + "/collections/" + album.id);
      // During a resolution change the decoded image stays until its replacement is ready.
      const img = page.locator('.read-image[aria-busy="false"] img');
      await expect(img).toHaveJSProperty("naturalWidth", 960);
      await page.setViewportSize({ width: 1280, height: 800 });
      await expect(img).toHaveJSProperty("naturalWidth", 1600);
      await page.setViewportSize({ width: 400, height: 800 });
      await expect(img).toHaveJSProperty("naturalWidth", 960);
      await img.click();
      await expect(page.locator(".frame img")).toHaveJSProperty(
        "naturalWidth",
        1600,
      );
    } finally {
      await s.close();
    }
  });
});
