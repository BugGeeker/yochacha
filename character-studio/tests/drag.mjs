import { chromium } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const browser = await chromium.launch({ channel: "chrome" });
const dir = mkdtempSync(join(tmpdir(), "yuzu-"));
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
  });
  page.setDefaultTimeout(12000);
  page.on("pageerror", (e) => {
    throw e;
  });
  await page.goto("http://127.0.0.1:5198/");
  await page.getByText("模型就绪", { exact: false }).waitFor();
  const btn = (name) =>
    page
      .locator('button[title="' + name + '"]')
      .first()
      .click();
  async function read() {
    const [file] = await Promise.all([
      page.waitForEvent("download"),
      btn("保存场景"),
    ]);
    await file.saveAs(join(dir, "saved.json"));
    return JSON.parse(fs.readFileSync(join(dir, "saved.json"), "utf8"));
  }
  const drag = async (x, y, dx, dy) => {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 8 });
    await page.mouse.up();
  };
  await page.mouse.click(662, 390);
  await page.waitForTimeout(300);
  assert.equal(
    await page.locator("select[aria-label=关节]").inputValue(),
    "Head",
  );
  const frontal = await read();
  await drag(765, 406, -23, -14);
  const turned = await read();
  assert.ok(turned.pose.rot.Head);
  assert.deepEqual(turned.cam, frontal.cam);
  await page.screenshot({ path: "previews/fk.png" });
  await btn("重置场景");
  await btn("骨骼控制点");
  await page.waitForTimeout(400);
  const start = await read();
  await drag(604, 590, 18, -68);
  await page.screenshot({ path: "previews/drag.png" });
  const hand = await read();
  assert.notDeepEqual(hand.pose.rot, start.pose.rot);
  assert.ok(hand.pose.targets["Hand.R"]);
  assert.deepEqual(hand.cam, start.cam);
  await btn("撤销");
  assert.deepEqual((await read()).pose, start.pose);
  await btn("重做");
  assert.deepEqual((await read()).pose, hand.pose);
  await drag(763, 707, 23, -33);
  const foot = await read();
  assert.ok(foot.pose.targets["Foot.L"]);
  assert.deepEqual(foot.cam, start.cam);
  await btn("骨骼控制点");
  await drag(500, 500, 90, 33);
  const orbited = await read();
  assert.notDeepEqual(orbited.cam, start.cam);
  await page.waitForTimeout(400);
  await page.reload();
  await page.getByText("模型就绪", { exact: false }).waitFor();
  assert.deepEqual(await read(), orbited);
  await btn("重置场景");
  const chooser = page.waitForEvent("filechooser");
  await btn("加载场景");
  await (await chooser).setFiles(join(dir, "saved.json"));
  await page.waitForTimeout(500);
  assert.deepEqual(await read(), orbited);
  console.log(
    "Hand/ankle IK, camera isolation, undo/redo, orbit, autosave, file round trip passed",
  );
} finally {
  await browser.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
