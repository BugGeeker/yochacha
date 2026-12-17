import { test, expect } from "@playwright/test";
import { server, client, password, fixture } from "../support/api.mjs";
import { join } from "node:path";
test.use({
  hasTouch: true,
  viewport: { width: 375, height: 720 },
  reducedMotion: "no-preference",
});
test("创作者下拉支持触屏、搜索、键盘、新名称和清空", async ({
  page,
  browserName,
}) => {
  const s = await server(
    { chromium: 4401, webkit: 4402, firefox: 4403 }[browserName],
  );
  const a = client(s.base),
    login = { username: "studio", password: password() };
  const button = (name) =>
    page.getByRole("button", { name, exact: true }).first();
  const field = (name) => page.getByLabel(name, { exact: true });
  const input = field("创作者（可选）");
  const tags = page.locator(".credit-tag .truncate");
  const menu = page.getByRole("listbox");
  const option = (name) => page.getByRole("option", { name, exact: true });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(6000);
  try {
    await a("setup", { locale: "en-US", ...login, encrypted: false });
    await a("sessions", login);
    const { id } = await a("collections", {
      title: "山间",
      creator: "夏木",
      issue: 1,
    });
    for (const name of ["初夏", "青禾", "Lake", "溪上"])
      await a("creators", { name });
    await page.goto(s.base + "/collections/" + id + "/edit");
    await field("用户名").fill(login.username);
    await field("密码").fill(login.password);
    await button("登录").click();
    await page.getByRole("button", { name: /作品集资料/ }).tap();
    await expect(tags).toHaveText(["夏木"]);
    await expect(field("藏品类别")).toHaveCount(0);
    await button("选择创作者").tap();
    await expect(menu).toBeVisible();
    await expect(menu).toHaveCSS("background-color", "rgba(27, 31, 39, 0.86)");
    await expect(option("夏木")).toHaveCount(0);
    await expect(option("初夏")).toBeVisible();
    await expect
      .poll(async () => {
        const anchor = await input.boundingBox(),
          list = await menu.boundingBox();
        return list.y - anchor.y - anchor.height;
      })
      .toBeGreaterThanOrEqual(5);
    if (process.env.YO_LAYOUT)
      await page.screenshot({
        path: join(process.env.YO_LAYOUT, "creator-mobile.png"),
        animations: "disabled",
      });
    await option("青禾").tap();
    await expect(tags).toHaveText(["夏木", "青禾"]);
    await button("移除署名 夏木").tap();
    await expect(menu).toHaveCount(0);
    await input.fill("夏");
    await expect(option("夏木")).toBeVisible();
    await expect(option("初夏")).toBeVisible();
    await expect(option("青禾")).toHaveCount(0);
    await input.dispatchEvent("keydown", { key: "Enter", isComposing: true });
    await expect(tags).toHaveText(["青禾"]);
    await input.press("Enter");
    await expect(tags).toHaveText(["青禾", "夏"]);
    await button("移除署名 夏").click();
    await input.fill("夏");
    await option("夏木").click();
    await expect(tags).toHaveText(["青禾", "夏木"]);
    await button("移除署名 青禾").click();
    await button("移除署名 夏木").click();
    await expect(input).toHaveValue("");
    await input.fill("laKe");
    await expect(option("Lake")).toBeVisible();
    await expect(option("新建「laKe」")).toHaveCount(0);
    await input.press("Enter");
    await expect(tags).toHaveText(["Lake"]);
    await input.fill("LAKE");
    await input.press("Enter");
    await expect(tags).toHaveText(["Lake"]);
    await button("移除署名 Lake").click();
    await input.fill("林间");
    await expect(option("新建「林间」")).toBeVisible();
    await input.press("Enter");
    await expect(menu).toHaveCount(0);
    await expect(tags).toHaveText(["林间"]);
    expect((await a("creators")).items.some((c) => c.name === "林间")).toBe(
      false,
    );
    await button("保存").click();
    await expect
      .poll(async () => (await a("collections/" + id)).author)
      .toBe("林间");

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(s.base + "/collections/" + id + "/edit");
    await expect(tags).toHaveText(["林间"]);
    await input.click();
    await expect(menu).toBeVisible();
    await expect
      .poll(async () => {
        const anchor = await input.boundingBox(),
          list = await menu.boundingBox();
        return list.y - anchor.y - anchor.height;
      })
      .toBeGreaterThanOrEqual(5);
    if (process.env.YO_LAYOUT)
      await page.screenshot({
        path: join(process.env.YO_LAYOUT, "creator-desktop.png"),
        animations: "disabled",
      });
    await input.press("Escape");
    await expect(menu).toHaveCount(0);
    await page.goto(s.base + "/");
    const credit = page.locator(".tile .credit").first();
    await expect(credit.locator(".issue")).toHaveText("第 1 期");
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      const [author, issue] = await credit
        .locator("a, .issue")
        .evaluateAll((els) =>
          els.map((el) => [
            el.getBoundingClientRect().top,
            getComputedStyle(el).fontSize,
            getComputedStyle(el).lineHeight,
          ]),
        );
      expect(author).toEqual(issue);
    }
    await button("新建作品集").click();
    await expect(field("藏品类别")).toHaveCount(0);
    await expect
      .poll(async () => {
        const heights = await page
          .getByRole("dialog")
          .locator('.creator-anchor, input[type="number"]')
          .evaluateAll((els) => els.map((el) => el.offsetHeight));
        return heights;
      })
      .toEqual([48, 48]);
    await input.click();
    await expect(option("林间")).toBeVisible();
    await input.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(page.getByRole("dialog")).toBeVisible();
    await input.fill("青");
    await option("青禾").click();
    await expect(tags).toHaveText(["青禾"]);
    await field("名称").fill("清泉");
    const labels = field("标签");
    await labels.fill("长".repeat(43));
    await button("保存").click();
    await expect(page.getByRole("alert")).toBeVisible();
    expect((await a("collections")).items).toHaveLength(1);
    await labels.fill("春日，山水");
    await button("保存").click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const created = (await a("collections")).items.filter(
      (c) => c.title === "清泉",
    );
    expect(created).toHaveLength(1);
    expect((await a("collections/" + created[0].id)).tags.sort()).toEqual([
      "山水",
      "春日",
    ]);
    await button("导入").click();
    await page
      .locator('input[type="file"]:not([webkitdirectory])')
      .setInputFiles({
        name: "习作.png",
        mimeType: "image/png",
        buffer: fixture(),
      });
    await field("分组方式").click();
    await option("新建作品集").click();
    await field("创作者").click();
    await option("夏木").click();
    await expect(tags).toHaveText(["夏木"]);
    expect(errors).toEqual([]);
  } finally {
    await s.close();
  }
});
