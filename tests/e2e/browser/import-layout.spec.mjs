import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
  client,
  fixture,
  loginBody,
  password,
  server,
} from "../support/api.mjs";

test("fnOS 导入表单在不同窗口宽度下保留创作者输入空间和可操作的菜单", async ({
  page,
}) => {
  const root = await mkdtemp(join(tmpdir(), "yo-layout-"));
  const original = process.env;
  process.env = {
    ...original,
    TRIM_APPDEST: root,
    YOCHACHA_FPK: "1",
    TRIM_API_TOKEN: "",
    TRIM_DATA_ACCESSIBLE_PATHS: root,
  };
  const s = await server(0).finally(() => {
    process.env = original;
  });
  const a = client(s.base);
  const button = (name) =>
    page.getByRole("button", { name, exact: true }).first();
  const field = (name) => page.getByLabel(name, { exact: true });
  const dialog = page.getByRole("dialog", { name: "导入作品" });
  const input = field("创作者");
  const menu = page.getByRole("listbox");
  const capture = async (name) => {
    if (process.env.YO_LAYOUT)
      await page.screenshot({
        path: join(process.env.YO_LAYOUT, name + ".png"),
        animations: "disabled",
      });
  };
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  try {
    const dir = join(root, "test111");
    await mkdir(dir);
    const png = fixture();
    const jpg = execFileSync(
      "ffmpeg",
      [
        "-v",
        "error",
        "-i",
        "pipe:0",
        "-f",
        "image2pipe",
        "-c:v",
        "mjpeg",
        "pipe:1",
      ],
      { input: png },
    );
    await writeFile(join(dir, "01.png"), png);
    await writeFile(join(dir, "02.jpg"), jpg);
    await writeFile(join(dir, "03.jpg"), jpg);
    const login = { username: "curator", password: password() };
    await a("setup", { ...login, encrypted: false, locale: "zh-CN" });
    await a("sessions", login);
    for (const name of [
      "克劳德·莫奈",
      "卡尔顿·沃特金斯",
      "卡米耶·毕沙罗",
      "古斯塔夫·勒格雷",
      "夏尔·马维尔",
      "很长的创作者名称".repeat(4),
    ])
      await a("creators", { name });
    await page.request.post(s.base + "/api/sessions", {
      headers: { "x-yochacha": "1" },
      data: await loginBody(s.base, login),
    });
    await page.goto(s.base);
    await button("导入").click();
    await button("从 fnOS 导入").click();
    await button(basename(root)).click();
    await page.getByRole("checkbox", { name: "test111" }).check();
    await button("确认选择").click();
    await button("AVIF").click();
    await expect(field("作品集名称")).toHaveValue("test111");
    await expect(input).toBeVisible();
    for (const [width, height] of [
      [1280, 800],
      [390, 844],
      [320, 568],
      [360, 720],
      [375, 812],
      [430, 932],
      [568, 320],
      [640, 740],
      [641, 740],
      [700, 768],
      [768, 1024],
      [844, 390],
      [870, 750],
      [871, 750],
      [1024, 768],
      [1440, 900],
      [1920, 1080],
    ]) {
      await test.step(width + "×" + height, async () => {
        await page.setViewportSize({ width, height });
        await dialog
          .locator(".import-content")
          .evaluate((el) => (el.scrollTop = 0));
        await expect(button("导入 3 项")).toBeInViewport({ ratio: 1 });
        await capture("import-" + width);
        const layout = await dialog.evaluate((el) => {
          const box = (selector) =>
            el.querySelector(selector).getBoundingClientRect();
          const author = box(".creator-anchor input"),
            anchor = box(".creator-anchor"),
            group = box('article [role="combobox"][aria-label="分组方式"]'),
            title = box("article input");
          return {
            width: author.width,
            gap: anchor.right - author.right,
            stacked: title.top >= group.bottom,
            overflow: [
              el,
              ...el.querySelectorAll(
                ".import-content, article, .form-grid, .credits-field",
              ),
            ].some((n) => n.scrollWidth > n.clientWidth + 1),
          };
        });
        expect(layout.overflow).toBe(false);
        expect(layout.stacked).toBe(width <= 640);
        expect(layout.width).toBeGreaterThanOrEqual(160);
        expect(layout.gap).toBeGreaterThanOrEqual(6);
        await input.click();
        await expect(menu).toBeInViewport({ ratio: 1 });
        await expect
          .poll(async () => {
            const region = await dialog
              .locator(".import-content")
              .boundingBox();
            const list = await menu.boundingBox();
            return (
              list.y >= region.y &&
              list.y + list.height <= region.y + region.height
            );
          })
          .toBe(true);
        await capture("import-" + width + "-open");
        await menu.getByRole("option", { name: "克劳德·莫奈" }).click();
        await expect(dialog.locator(".credit-tag")).toHaveText("克劳德·莫奈");
        await expect(input).toBeFocused();
        await button("移除署名 克劳德·莫奈").click();
        await expect(input).toHaveValue("");
      });
    }
    await page.setViewportSize({ width: 320, height: 568 });
    await expect(field("藏品类别")).toHaveCount(0);
    await expect(button("自定义类别")).toHaveCount(0);
    await input.fill("章小鱼");
    await input.press("Enter");
    await input.fill("林小满");
    await menu.getByRole("option", { name: "新建「林小满」" }).click();
    await input.fill("陆遥");
    await input.press("Enter");
    await expect(dialog.locator(".credit-tag")).toHaveText([
      "章小鱼",
      "林小满",
      "陆遥",
    ]);
    await expect(input).toBeFocused();
    await expect(input).toBeInViewport({ ratio: 1 });
    await expect
      .poll(
        async () =>
          (await input.boundingBox()).y + (await input.boundingBox()).height <=
          (await button("导入 3 项").boundingBox()).y,
      )
      .toBe(true);
    await capture("creator-wrap");
    await button("厂牌与期号").click();
    await expect(field("期号")).toBeInViewport({ ratio: 1 });
    await field("期号").fill("5");
    await capture("import-studio");
    await expect(
      dialog
        .locator(".import-content")
        .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    ).resolves.toBe(true);
    await button("导入 3 项").click();
    await expect(dialog).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await s.close();
    await rm(root, { recursive: true, force: true });
  }
});
