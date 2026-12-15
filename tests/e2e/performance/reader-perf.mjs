// 使用独立实例与合成响应复测滚动，统计 HTTP 请求、页面节点和 GC 后的 JS 堆。
import assert from "node:assert/strict";
import { chromium } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { client, password, server } from "../support/api.mjs";
import { randomUUID } from "node:crypto";
const service = await server(4421);
let browser;
try {
  browser = await chromium.launch({ channel: "chrome" });
  const html = await fetch(service.base);
  assert.equal(
    html.headers.get("cache-control"),
    "private, max-age=60, must-revalidate",
  );
  const index = await html.text();
  const health = await fetch(service.base + "/api/health");
  assert.equal(health.headers.get("cache-control"), "no-store");
  await health.text();
  const bundles = [...index.matchAll(/"(\/assets\/[^"]+\.(?:js|css))"/g)];
  assert.ok(bundles.length >= 2);
  for (const [, file] of bundles) {
    let content;
    for (const encoding of ["identity", "br", "gzip"]) {
      const r = await fetch(service.base + file, {
        headers: { "accept-encoding": encoding },
      });
      assert.equal(
        r.headers.get("content-encoding"),
        encoding === "identity" ? null : encoding,
      );
      assert.equal(r.headers.get("vary"), "Accept-Encoding");
      assert.match(r.headers.get("cache-control"), /immutable/);
      const bytes = Buffer.from(await r.arrayBuffer());
      if (content) assert.ok(content.equals(bytes));
      content = bytes;
    }
    // 首屏仅使用状态、恢复进度、会话与浏览接口。
    if (file.endsWith(".js")) {
      const source = content.toString();
      assert.ok(
        !/\/api\/(?:admin\/(?:backups|backup-uploads|settings|users|libraries)|imports|jobs|job-batches|me\/)/.test(
          source,
        ),
        "首屏包含隐藏面板的接口",
      );
      assert.ok(
        !/YOCHACHA_(?:SETUP_TOKEN|DATA)|#\/components\/schemas\//.test(source),
        "静态资源混入配置或规范",
      );
    }
  }
  const a = client(service.base),
    login = { username: "test", password: password() };
  await a("setup", { locale: "zh-CN", ...login, encrypted: false });
  await a("sessions", login);
  await a("me/skin-tone", { skinTone: "peach" }, "PATCH");
  const { id } = await a("collections", { title: "临时画廊" });
  const path = "/collections/" + id,
    detail = await a("collections/" + id + "/items");
  const page = await browser.newPage({
    locale: "zh-CN",
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 2,
  });
  await page.addInitScript(() => {
    const urls = new Set();
    const { createObjectURL, revokeObjectURL } = URL;
    URL.createObjectURL = (blob) => {
      const url = createObjectURL.call(URL, blob);
      urls.add(url);
      return url;
    };
    URL.revokeObjectURL = (url) => {
      urls.delete(url);
      revokeObjectURL.call(URL, url);
    };
    window.activeImages = () => urls.size;
  });
  let details = 0,
    playback = 0;
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  const image = execFileSync("ffmpeg", [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "testsrc2=size=1800x1200",
    "-frames:v",
    "1",
    "-c:v",
    "png",
    "-f",
    "image2pipe",
    "pipe:1",
  ]);
  const items = Array.from({ length: 500 }, (_, i) => {
    const asset = randomUUID();
    return {
      id: asset,
      cover: asset,
      kind: "image",
      width: 1800,
      height: 1200,
      title: i + ".png",
      mainImage: randomUUID(),
      thumbnail: randomUUID(),
      tags: [],
      grant: null,
    };
  });
  await page.route("**/api" + path + "/items**", (r) => {
    details++;
    return r.fulfill({
      json: {
        ...detail,
        items,
        total: items.length,
        album: { ...detail.album, count: items.length },
      },
    });
  });
  const seen = new Set(),
    posters = new Set();
  let posterRequests = 0,
    streamRequests = 0;
  let count = 0,
    maxImages = 0;
  await page.route("**/api/assets/**", (r) => {
    const url = new URL(r.request().url()).pathname;
    const index = items.findIndex((i) => url.includes(i.id));
    const item = items[index];
    if (url.endsWith("/playback")) {
      playback++;
      const video = item.kind === "video";
      return r.fulfill({
        json: {
          id: video ? item.stream : item.mainImage,
          purpose: "main",
          mime: video ? "video/mp4" : "image/png",
          size: video ? 65536 : image.length,
        },
      });
    }
    if (item.kind === "video") {
      if (!url.endsWith(item.thumbnail)) {
        streamRequests++;
        return r.abort();
      }
      posters.add(index);
      posterRequests++;
    } else if (url.endsWith(item.mainImage)) {
      seen.add(r.request().url());
      count++;
    }
    return r.fulfill({
      body: image,
      contentType: "image/png",
      headers: { "cache-control": "no-store" },
    });
  });
  await page.goto(service.base + path);
  const assets = () =>
    page.evaluate(() =>
      performance
        .getEntriesByType("resource")
        .filter((e) => e.name.includes("/assets/") && !e.name.includes("/api/"))
        .reduce((n, e) => n + e.encodedBodySize, 0),
    );
  await page.getByLabel("用户名", { exact: true }).waitFor();
  const loginBytes = await assets();
  await page.getByLabel("用户名", { exact: true }).fill(login.username);
  await page.getByLabel("密码", { exact: true }).fill(login.password);
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await page.locator(".read-image img").first().waitFor();
  const measure = async () => {
    await cdp.send("HeapProfiler.collectGarbage");
    const { metrics } = await cdp.send("Performance.getMetrics");
    const stats = Object.fromEntries(metrics.map((m) => [m.name, m.value]));
    const dom = await page.evaluate(
      () => document.querySelectorAll(".reader *").length,
    );
    return {
      nodes: dom,
      toneLayers: await page.locator(".reader .tone-image").count(),
      heap: stats.JSHeapUsedSize,
      scriptMs: Math.round(stats.ScriptDuration * 1000),
      layoutMs: Math.round(stats.LayoutDuration * 1000),
    };
  };
  if (
    await page.evaluate(
      () => !!document.createElement("canvas").getContext("webgl"),
    )
  )
    await page.locator(".reader .tone-image").first().waitFor();
  const before = await measure();
  const reading = await assets();
  const visit = async (i) => {
    const article = page.locator(".reader article").nth(i);
    await article.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await article
      .locator("img")
      .first()
      .evaluate((img) => img.decode());
    await page.waitForTimeout(85);
    maxImages = Math.max(maxImages, await page.locator(".reader img").count());
  };
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i <= 20; i += 2) await visit(i);
    for (let i = 18; i >= 0; i -= 2) await visit(i);
  }
  const after = await measure();
  const prePreview = count;
  for (let i = 0; i < 2; i++) {
    await page.locator(".read-image").first().click();
    await page.locator(".frame img").evaluate((img) => img.decode());
    await page.getByRole("button", { name: "关闭预览" }).click();
  }
  console.log(
    JSON.stringify({
      details,
      playback,
      loginBytes,
      reading,
      before,
      after,
      scrollScriptMs: after.scriptMs - before.scriptMs,
      scrollLayoutMs: after.layoutMs - before.layoutMs,
      maxImages,
      unique: seen.size,
      requests: count,
      previewRequests: count - prePreview,
      imageBytes: image.length * count,
    }),
  );
  assert.equal(count, seen.size);
  assert.equal(playback, 1);
  // 390×844 下最多 8 张处在加载窗口，另有 2 个未完成请求。
  const memory = await page.evaluate(() => navigator.deviceMemory);
  const idleMiB = memory && memory <= 4 ? 48 : memory && memory >= 8 ? 128 : 80;
  const maxMounted =
    8 + 2 + Math.floor((idleMiB * 1024 ** 2) / (1800 * 1200 * 4));
  assert.ok(maxImages <= maxMounted && after.nodes < 1600);
  assert.ok(await page.evaluate(() => window.activeImages() > 0));
  // 跨过可复用窗口，确保多轮滚动不会保留旧 URL。
  const samples = [];
  for (let n = 0; n < 3; n++) {
    for (let i = 0; i < 500; i += 25) await visit(i);
    const active = await page.evaluate(() => window.activeImages());
    assert.ok(active <= maxMounted);
    const metrics = await measure();
    assert.ok(metrics.toneLayers <= 5);
    samples.push({ active, ...metrics });
  }
  console.log(JSON.stringify({ samples }));
  // 首次打开异步导入面板时仍能接收 drop 事件中的文件，不提交导入。
  await page.locator(".studio").evaluate((el, png) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([png], "test.png", { type: "image/png" }));
    el.dispatchEvent(
      new DragEvent("drop", { dataTransfer, bubbles: true, cancelable: true }),
    );
  }, new Uint8Array(image));
  await page
    .getByRole("button", { name: "导入 1 项", exact: true })
    .waitFor({ timeout: 5000 });
  await page.keyboard.press("Shift+Escape");
  await page.getByText("画廊已隐藏").waitFor();
  assert.equal(await page.evaluate(() => window.activeImages()), 0);

  // 超过 12 个近期视频节点后回滑，仍可复用封面及播放选项。
  items.length = 24;
  for (const item of items) {
    Object.assign(item, {
      kind: "video",
      mainImage: null,
      stream: randomUUID(),
      title: item.title.replace(".png", ".mp4"),
      duration: 30,
    });
  }
  playback = 0;
  await page.getByRole("button", { name: "继续浏览" }).click();
  await page.locator(".video-poster").first().waitFor();
  for (let i = 0; i < 24; i += 2) await visit(i);
  for (let i = 23; i >= 0; i -= 2) await visit(i);
  console.log(
    JSON.stringify({
      posters: posters.size,
      posterRequests,
      playback,
      streamRequests,
    }),
  );
  assert.equal(posters.size, 24);
  assert.equal(posterRequests, posters.size);
  assert.equal(playback, posters.size);
  assert.equal(streamRequests, 0);
} finally {
  await browser?.close();
  await service.close();
}
