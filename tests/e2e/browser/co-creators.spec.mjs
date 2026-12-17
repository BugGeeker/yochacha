import { test, expect } from "@playwright/test";
import {
  client,
  server,
  password,
  loginBody,
  fixture,
} from "../support/api.mjs";

test("多人共创的选择、顺序、撤销、筛选与移除只影响同一套作品", async ({
  page,
}) => {
  const s = await server(0),
    a = client(s.base);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const field = (name) => page.getByLabel(name, { exact: true });
  const choose = async (name) => {
    await page.locator(".creator-anchor input").first().click();
    await page.getByRole("option", { name, exact: true }).click();
  };
  const visible = page.locator(".coauthors a:visible");
  try {
    const login = { username: "curator", password: password() };
    await a("setup", { locale: "zh-CN", ...login, encrypted: false });
    await a("sessions", login);
    await page.request.post(s.base + "/api/sessions", {
      headers: { "x-yochacha": "1" },
      data: await loginBody(s.base, login),
    });
    for (const name of ["梨霜儿", "林岚", "南栀"])
      await a("creators", {
        name,
        avatar: { data: fixture().toString("base64") },
      });
    await page.goto(s.base);
    await field("新建作品集").click();
    await field("名称").fill("山海之间");
    await field("期号（可选）").fill("12");
    for (const name of ["梨霜儿", "林岚", "南栀"]) await choose(name);
    await field("创作者（可选）").fill("苏禾");
    await page.getByRole("option", { name: "新建「苏禾」" }).click();
    await button("排序").click();
    await button("上移 林岚").click();
    await button("完成").click();
    await expect(page.locator(".credit-tag .truncate")).toHaveText([
      "林岚",
      "梨霜儿",
      "南栀",
      "苏禾",
    ]);
    await button("保存").click();
    const tile = page.locator(".tile");
    await expect(tile).toHaveCount(1);
    await expect(tile.locator(".credit")).toContainText("+3");
    const [{ id }] = (await a("collections")).items;
    const path = "/collections/" + id;
    const saved = async () =>
      (await a(path.slice(1))).creators.map((c) => c.name);
    expect(await saved()).toEqual(["林岚", "梨霜儿", "南栀", "苏禾"]);
    await tile.getByRole("link", { name: "4 位创作者" }).click();
    await expect(page).toHaveURL(s.base + path);
    await expect(visible).toHaveCount(4);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(visible).toHaveCount(3);
    const controls = page.locator(".gallery-heading .view-controls button");
    expect(
      await controls.evaluateAll((buttons) =>
        buttons.every((btn) => btn.getBoundingClientRect().height >= 44),
      ),
    ).toBe(true);
    const toggle = button("创作者列表");
    const before = await toggle.boundingBox();
    await toggle.click();
    await expect(visible).toHaveCount(4);
    const collapse = button("收起署名");
    await expect(collapse).toHaveAttribute("aria-expanded", "true");
    const after = await collapse.boundingBox();
    expect(after.y).toBeCloseTo(before.y, 0);
    expect(after.x).toBeCloseTo(before.x, 0);
    expect(after.height).toBeGreaterThanOrEqual(44);
    await collapse.click();
    await expect(visible).toHaveCount(3);
    await toggle.click();
    await visible.last().click();
    await expect(tile).toHaveCount(1);
    await expect(page.locator(".profile-heading")).toContainText("苏禾");
    await page.goto(s.base + path + "/edit");
    const summary = page.locator(".section-toggle small");
    await expect(summary).toContainText("4 位创作者");
    await page.locator(".section-toggle").click();
    await expect(summary).toBeHidden();
    await button("排序").click();
    await button("下移 林岚").click();
    await page
      .locator(".credit-actions")
      .getByRole("button", { name: "取消" })
      .click();
    await expect(page.locator(".credit-tag .truncate")).toHaveCount(4);
    await button("移除署名 苏禾").click();
    await button("排序").click();
    await button("下移 林岚").click();
    await button("完成").click();
    expect(await saved()).toHaveLength(4);
    await button("保存").click();
    await expect.poll(saved).toEqual(["梨霜儿", "林岚", "南栀"]);
    await page.reload();
    await expect(visible.locator(".truncate")).toHaveText([
      "梨霜儿",
      "林岚",
      "南栀",
    ]);
    expect(
      (await a("creators")).items.find((p) => p.name === "苏禾").count,
    ).toBe(0);
    await a("collections", { title: "同行", creator: "南栀、苏禾" });
    await page.goto(s.base);
    await button("导入").click();
    await page
      .locator('input[type="file"]:not([webkitdirectory])')
      .setInputFiles({
        name: "海岸.png",
        mimeType: "image/png",
        buffer: fixture(),
      });
    await field("分组方式").click();
    await page
      .getByRole("option", { name: "新建作品集", exact: true })
      .click();
    await choose("南栀");
    await choose("苏禾");
    await expect(page.locator(".credit-tag .truncate")).toHaveText([
      "南栀",
      "苏禾",
    ]);
    await field("作品集名称").fill("同行");
    await expect(page.locator(".folder-preview .notice")).toHaveCount(0);
    const original = (await a("creators")).items.find((p) => p.name === "苏禾");
    await a("creators/" + original.id, { name: "苏禾改名" }, "PATCH");
    await button("导入 1 项").click();
    await expect
      .poll(async () => {
        const item = (await a("collections")).items.find(
          (c) => c.title === "同行" && c.creatorNames?.length === 2,
        );
        return item
          ? (await a("collections/" + item.id)).creators.map((c) => c.name)
          : [];
      })
      .toEqual(["南栀", "苏禾改名"]);
    expect((await a("creators")).items.some((p) => p.name === "苏禾")).toBe(
      false,
    );
    await a("collections", {
      title: "窄屏测试",
      creators: ["梨霜儿", "林岚", "南栀", "苏禾改名"],
      studio: "很长的厂牌名称",
      issue: 4294967295,
    });
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto(s.base);
    const credit = tile.filter({ hasText: "窄屏测试" }).locator(".credit");
    await expect(credit).toContainText("+3");
    // Glyph widths vary with the runner's CJK fallback font.
    const name = credit.locator(".by-creator a").first();
    await expect(name).toHaveText("梨霜儿");
    await expect(name).toBeVisible();
    for (const element of [credit, name]) {
      await expect
        .poll(() => element.evaluate((el) => el.scrollWidth - el.clientWidth))
        .toBeLessThanOrEqual(0);
    }
    const author = credit.locator(".by-creator");
    const publication = credit.locator(".publication");
    await expect(credit).toHaveClass(/split/);
    const top = await author.boundingBox();
    expect((await publication.boundingBox()).y).toBeGreaterThanOrEqual(
      top.y + top.height,
    );
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(credit).not.toHaveClass(/split/);
    expect((await publication.boundingBox()).y).toBeCloseTo(
      (await author.boundingBox()).y,
      0,
    );
    expect(errors).toEqual([]);
  } finally {
    await s.close();
  }
});
