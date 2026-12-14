import { test, expect } from "@playwright/test";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { readFile } from "node:fs/promises";
import { server, client, importFile, password } from "../support/api.mjs";

test("大 JPEG 的加密阅读版、旧库补算和按需高清", async ({
  page,
  browserName,
}) => {
  const s = await server(
    { chromium: 4457, firefox: 4458, webkit: 4459 }[browserName],
  );
  try {
    const a = client(s.base),
      login = { username: "paper", password: password() };
    await a("setup", { ...login, token: s.token, encrypted: true });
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
    const variants = async () => (await a(path + "/playback")).items;
    await expect
      .poll(async () => (await a("jobs")).items[0].state, { timeout: 40000 })
      .toBe("done");
    const first = (await variants()).find((v) => v.purpose === "reading");
    expect(first.mime).toBe("image/webp");
    expect(first.size).toBeLessThan(jpeg.length);
    const dbpath = join(s.data, "library.sqlite");
    await s.stop();
    const db = new DatabaseSync(dbpath);
    // 在临时库模拟旧版本的大缩略图，验证轮换时保留原件。
    db.exec("PRAGMA foreign_keys=ON");
    db.prepare("DELETE FROM variants WHERE asset=? AND purpose='thumb'").run(
      asset,
    );
    db.prepare("UPDATE variants SET purpose='thumb' WHERE id=?").run(first.id);
    db.close();
    await s.restart();
    const locked = new DatabaseSync(dbpath, { readOnly: true });
    expect(
      locked
        .prepare("SELECT count(*) n FROM variants WHERE purpose='reading'")
        .get().n,
    ).toBe(0);
    locked.close();
    await a("sessions", login);
    await expect
      .poll(
        async () => (await variants()).some((v) => v.purpose === "reading"),
        { timeout: 35000 },
      )
      .toBe(true);
    const output = await variants();
    const reading = output.find((v) => v.purpose === "reading"),
      original = output.find((v) => v.purpose === "original");
    expect(reading.id).not.toBe(first.id);
    const encrypted = await readFile(
      join(s.data, "objects", reading.id.replaceAll("-", "")),
    );
    const data = await a(path + "/variants/" + reading.id);
    expect(data.subarray(8, 12).toString()).toBe("WEBP");
    expect(encrypted.includes(data.subarray(0, 32))).toBe(false);
    const album = (await a("collections")).items[0];
    await expect
      .poll(async () => (await a("collections/" + album.id)).items[0].thumbnail)
      .not.toBe(first.id);
    const card = (await a("collections/" + album.id)).items[0];
    expect(card.reading).toBe(reading.id);
    const thumb = await a(path + "/variants/" + card.thumbnail);
    console.log(
      "JPEG / reading WebP / thumb bytes",
      jpeg.length,
      reading.size,
      thumb.length,
    );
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
    await expect(img).toHaveJSProperty("naturalWidth", 2400);
    expect(lookups).toBe(0);
    expect(downloads).toContainEqual([reading.id, "image/webp"]);
    expect(downloads.some(([id]) => id === original.id)).toBe(false);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.evaluate(() => {
      const decode = HTMLImageElement.prototype.decode;
      HTMLImageElement.prototype.decode = async function () {
        await decode.call(this);
        if (!this.closest(".frame")) return;
        HTMLImageElement.prototype.decode = decode;
        await new Promise((resolve) => {
          window.releaseDecode = resolve;
        });
      };
    });
    await img.click();
    const frame = page.locator(".frame img");
    await page.waitForFunction(() => !!window.releaseDecode);
    const preview = page.locator(".viewer-preview").first();
    await verifyImage(preview, data);
    await expect(preview).toBeVisible();
    await expect(frame).toHaveCSS("opacity", "0");
    await expect(frame).toHaveCSS("transition-duration", "0.03s");
    await page.evaluate(() => window.releaseDecode());
    await expect(frame).toHaveCSS("opacity", "1");
    await expect(preview).toBeHidden();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await verifyImage(frame, jpeg);
    await expect(frame).toHaveJSProperty("naturalWidth", 2400);
    await expect(page.getByRole("button", { name: "查看原图" })).toHaveCount(0);
    await expect
      .poll(() => downloads)
      .toContainEqual([original.id, "image/jpeg"]);
    await frame.click();
    await verifyImage(page.locator(".frame.zoom img"), jpeg);
    const button = (name) => page.getByRole("button", { name, exact: true });
    await button("关闭预览").click();
    await button("个人菜单").click();
    await expect(button("优化版")).toHaveAttribute("aria-pressed", "true");
    await button("原图").click();
    await verifyImage(img, jpeg);
    expect(downloads.filter(([id]) => id === original.id)).toHaveLength(1);
    await button("个人菜单").click();
    downloads.length = 0;
    await page.reload();
    await verifyImage(img, jpeg);
    await img.click();
    await verifyImage(frame, jpeg);
    await button("关闭预览").click();
    expect(downloads).toEqual([[original.id, "image/jpeg"]]);
    downloads.length = 0;
    await button("缩略图").click();
    await verifyImage(page.locator(".preview img").first(), jpeg);
    await page.locator(".preview").first().click();
    await verifyImage(frame, jpeg);
    await button("关闭预览").click();
    expect(downloads).toEqual([[original.id, "image/jpeg"]]);
    await button("连续阅读").click();
    await verifyImage(img, jpeg);
    await button("个人菜单").click();
    await button("优化版").click();
    await button("个人菜单").click();
    await verifyImage(img, data);
    for (const width of [320, 360, 390, 768, 900, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      await expect(page.locator(".gallery-heading")).toBeVisible();
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBe(width);
      const edit = await button("编辑").boundingBox(),
        view = await button("连续阅读").boundingBox();
      expect(
        Math.abs(edit.y + edit.height / 2 - (view.y + view.height / 2)),
      ).toBeLessThan(2);
      if (process.env.YO_LAYOUT)
        await page.screenshot({
          path: join(process.env.YO_LAYOUT, "heading-" + width + ".png"),
          animations: "disabled",
        });
    }
    downloads.length = 0;
    await button("缩略图").click();
    await verifyImage(page.locator(".preview img").first(), thumb);
    expect(downloads.some(([id]) => id === original.id)).toBe(false);
    await page.locator(".preview").first().click();
    await verifyImage(frame, jpeg);
    await button("关闭预览").click();
    expect(downloads.filter(([id]) => id === original.id)).toHaveLength(1);
    await button("编辑").click();
    await page.locator(".sort-handle").first().click();
    await expect(frame).toHaveAttribute("src", new RegExp(original.id + "$"));
    await button("关闭预览").click();
    expect((await a(path + "/variants/" + original.id)).equals(jpeg)).toBe(
      true,
    );
  } finally {
    await s.close();
  }
});
