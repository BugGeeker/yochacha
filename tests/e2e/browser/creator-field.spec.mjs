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
  const menu = page.getByRole("listbox");
  const option = (name) => page.getByRole("option", { name, exact: true });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(6000);
  try {
    await a("setup", { ...login, token: s.token, encrypted: false });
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
    await expect(input).toHaveValue("夏木");
    await button("选择创作者").tap();
    await expect(menu).toBeVisible();
    await expect(menu).toHaveCSS("background-color", "rgb(32, 33, 37)");
    await expect(option("夏木")).toHaveAttribute("aria-selected", "true");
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
    await expect(input).toHaveValue("青禾");
    await expect(menu).toHaveCount(0);
    await input.fill("夏");
    await expect(option("夏木")).toBeVisible();
    await expect(option("初夏")).toBeVisible();
    await expect(option("青禾")).toHaveCount(0);
    await input.press("Enter");
    await expect(input).toHaveValue("夏木");
    await input.click();
    await option("不指定创作者").click();
    await expect(input).toHaveValue("");
    await input.fill("laKe");
    await expect(option("Lake")).toBeVisible();
    await input.press("Enter");
    await expect(input).toHaveValue("Lake");
    await input.fill("林间");
    await expect(option("新建「林间」")).toBeVisible();
    await input.press("Enter");
    await expect(menu).toHaveCount(0);
    await expect(input).toHaveValue("林间");
    expect((await a("creators")).items.some((c) => c.name === "林间")).toBe(
      false,
    );
    await button("保存").click();
    await expect
      .poll(async () => (await a("collections/" + id)).author)
      .toBe("林间");

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(s.base + "/collections/" + id + "/edit");
    await expect(input).toHaveValue("林间");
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
    await expect
      .poll(async () => {
        const heights = await page
          .getByRole("dialog")
          .locator('input[role="combobox"], input[type="number"]')
          .evaluateAll((els) => els.map((el) => el.offsetHeight));
        return heights;
      })
      .toEqual([44, 44]);
    await input.click();
    await expect(option("林间")).toBeVisible();
    await input.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(page.getByRole("dialog")).toBeVisible();
    await input.fill("青");
    await option("青禾").click();
    await expect(input).toHaveValue("青禾");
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
    // 旧服务忽略创建请求中的标签。模拟第二步中断后修改名称并重试。
    await page.route("**/api/collections", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      const body = route.request().postDataJSON();
      delete body.tags;
      const response = await route.fetch({ postData: body });
      const { id } = await response.json();
      await route.fulfill({ json: { id } });
    });
    await page.route("**/api/collections/*/tags", (route) => route.abort(), {
      times: 1,
    });
    await button("新建作品集").click();
    await field("名称").fill("未完成");
    await labels.fill("一月");
    await button("保存").click();
    await expect(page.getByRole("alert")).toBeVisible();
    await field("名称").fill("冬日");
    await button("保存").click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const all = (await a("collections")).items;
    expect(all).toHaveLength(3);
    const retried = all.find((c) => c.title === "冬日");
    expect((await a("collections/" + retried.id)).tags).toEqual(["一月"]);
    await button("导入").click();
    await page
      .locator('input[type="file"]:not([webkitdirectory])')
      .setInputFiles({
        name: "习作.png",
        mimeType: "image/png",
        buffer: fixture(),
      });
    await field("分组方式").selectOption("new");
    await field("创作者").click();
    await option("夏木").click();
    await expect(field("创作者")).toHaveValue("夏木");
    expect(errors).toEqual([]);
  } finally {
    await s.close();
  }
});
