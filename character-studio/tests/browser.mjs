import { chromium } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
import { PNG } from "pngjs";
import { unzipSync } from "fflate";
const browser = await chromium.launch({
  channel: "chrome",
  args: ["--enable-unsafe-swiftshader"],
});
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    acceptDownloads: true,
  });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (e) => {
    console.error(e);
    errors.push(e);
  });
  page.on("console", (m) => {
    if (m.type() === "error") {
      console.log(m.text().slice(0, 300));
      errors.push(m.text());
    }
  });
  page.on("dialog", async (d) => {
    console.log(d.message());
    errors.push(d.message());
    await d.accept();
  });
  await page.goto("http://127.0.0.1:5198/");
  await page.getByText("模型就绪", { exact: false }).waitFor();
  const btn = (name) =>
    page
      .locator('button[title="' + name + '"]')
      .first()
      .click();
  const card = (name) =>
    page.locator(".cards button").filter({ hasText: name }).first().click();
  const screen = async (name) => {
    await page.waitForTimeout(400);
    await page.screenshot({ path: "previews/" + name + ".png" });
  };
  const save = async (name, fn) => {
    const [f] = await Promise.all([
      page.waitForEvent("download", { timeout: 60000 }),
      fn(),
    ]);
    await f.saveAs(name);
    console.log(name, fs.statSync(name).size);
  };
  const pic = async (name) =>
    save("previews/photos/" + name + ".png", () => btn("拍照"));
  await screen("studio");
  await card("挥手招呼");
  await btn("表情");
  await card("左眨眼");
  await screen("wave");
  await btn("导出图片");
  const menu = page.locator(".modal select");
  await menu.first().selectOption("透明 PNG");
  await menu.last().selectOption("4096×4096");
  await btn("关闭");
  await btn("骨骼控制点");
  await btn("三分线");
  await btn("地面网格");
  await pic("greeting-4k");
  const transparent = PNG.sync.read(
    fs.readFileSync("previews/photos/greeting-4k.png"),
  );
  assert.equal(transparent.width, 4096);
  assert.equal(transparent.data[3], 0);
  assert.equal(transparent.data[(2048 * 4096 + 2048) * 4 + 3], 255);
  await btn("重置场景");
  await btn("姿势");
  await card("欢迎光临");
  await btn("表情");
  await card("兴奋");
  await pic("welcome");
  await btn("场景");
  await btn("私匣夜色");
  await btn("背面");
  await pic("postcard");
  await btn("正面全身");
  await btn("姿势");
  await card("歪头好奇");
  await btn("表情");
  await card("疑惑");
  await btn("镜头");
  await page.locator('.shelf button[title="头像"]').click();
  await btn("场景");
  await btn("青瓷雾");
  await pic("curious");
  await btn("正面全身");
  await btn("姿势");
  await card("跃起定格");
  await btn("表情");
  await card("开心");
  await btn("场景");
  await btn("蜜桃汽水");
  await btn("灯光");
  await btn("明亮日系");
  await pic("jump");
  await btn("重置场景");
  await btn("四分之三");
  await pic("quarter");
  await btn("重置场景");
  await btn("姿势");
  await btn("IK");
  await screen("controls");
  await btn("骨骼控制点");
  await page.locator(".fold").filter({ hasText: "材质" }).click();
  await page.getByLabel("拓扑线框").check();
  await screen("wire");
  await btn("重置场景");
  await btn("动画");
  await btn("Wave");
  await screen("animation");
  await btn("停止");
  await btn("导出图片");
  await menu.last().selectOption("512×512");
  await page.locator(".modal button").filter({ hasText: "批量拍照" }).click();
  await page.getByLabel("开心", { exact: true }).check();
  await save("previews/batch.zip", () =>
    page.getByText("导出 2 张 · ZIP").click(),
  );
  assert.equal(
    Object.keys(unzipSync(fs.readFileSync("previews/batch.zip"))).length,
    2,
  );
  await btn("导出图片");
  await menu.first().selectOption("JPEG");
  await menu.last().selectOption("1920×1080");
  await page.getByLabel("2× 超采样").check();
  await btn("关闭");
  await save("previews/wide.jpg", () => btn("拍照"));
  assert.equal(fs.readFileSync("previews/wide.jpg").readUInt16BE(), 0xffd8);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
