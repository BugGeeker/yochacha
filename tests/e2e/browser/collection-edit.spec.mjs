import { test, expect } from "@playwright/test";
import { join } from "node:path";
import { server, client, password, fixture } from "../support/api.mjs";

test("同页预览、选图、成组排序、批量移出和追加作品", async ({
  page,
  browserName,
}) => {
  const s = await server(
      { chromium: 4437, webkit: 4438, firefox: 4439 }[browserName],
    ),
    a = client(s.base);
  const login = { username: "studio", password: password() };
  const button = (name) => page.getByRole("button", { name, exact: true });
  const field = (name) => page.getByLabel(name, { exact: true });
  const cards = page.locator(".sort-item"),
    picks = page.locator(".pick"),
    handles = page.locator(".sort-handle");
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(9000);
  try {
    await a("setup", { ...login, token: s.token, encrypted: true });
    await a("sessions", login);
    const { recovery } = await a("vault/setup", login);
    await a("vault/verify-recovery", { recovery });
    const image = fixture();
    const batch = await a("imports", {
      request: password(),
      items: Array.from({ length: 10 }, (_, i) => ({
        kind: "image",
        name: "春日习作-" + (i + 1) + ".png",
        group: "new:春日习作",
      })),
    });
    for (const id of batch.items)
      await a("imports/" + batch.id + "/items/" + id, image, "PUT");
    await a("imports/" + batch.id + "/commit", {});
    const cid = (await a("collections")).items[0].id,
      path = "collections/" + cid,
      url = s.base + "/" + path;
    const original = (await a(path)).items.map((c) => c.id);
    await page.goto(url + "?panel=order");
    await field("用户名").fill(login.username);
    await field("密码").fill(login.password);
    await button("登录").click();
    await expect(page).toHaveURL(url + "/edit");
    await expect(cards).toHaveCount(10);
    await page.reload();
    await expect(handles.first().locator("img")).toBeVisible();
    await handles.first().click();
    await expect(page).toHaveURL(url + "/edit?media=" + original[0]);
    await expect(page.locator(".frame img")).toBeVisible();
    await button("下一个").click();
    await expect(page).toHaveURL(url + "/edit?media=" + original[1]);
    await button("关闭预览").click();
    await expect(page).toHaveURL(url + "/edit");
    await picks.first().click();
    for (const [width, height] of [
      [320, 620],
      [390, 844],
      [768, 960],
      [844, 390],
      [1024, 768],
      [1280, 800],
    ]) {
      await page.setViewportSize({ width, height });
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBe(width);
      if (process.env.YO_LAYOUT)
        await page.screenshot({
          path: join(process.env.YO_LAYOUT, "editor-" + width + ".png"),
        });
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const sort = page.getByRole("combobox", { name: "排序方式" });
    await sort.click();
    await expect(
      page.getByRole("option", { name: "跟随全局" }),
    ).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("listbox")).toHaveCSS(
      "background-color",
      "rgb(32, 33, 37)",
    );
    if (process.env.YO_LAYOUT)
      await page.screenshot({
        animations: "disabled",
        path: join(process.env.YO_LAYOUT, "select.png"),
      });
    await page.getByRole("option", { name: "恢复原序" }).click();
    await expect(sort).toContainText("恢复原序");
    await sort.click();
    await page.getByRole("option", { name: "跟随全局" }).click();
    await expect(button("保存")).toBeDisabled();
    await page.getByRole("button", { name: /作品集资料/ }).click();
    await expect(field("标签")).toBeVisible();
    expect(
      await page
        .locator(".fold")
        .evaluate((el) => getComputedStyle(el).transitionDuration),
    ).toContain("0.24s");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect
      .poll(() =>
        page
          .locator(".fold")
          .evaluate((el) => getComputedStyle(el).transitionDuration),
      )
      .toBe("0s");
    await page.setViewportSize({ width: 1280, height: 800 });
    await button("设为封面").click();
    await picks.nth(1).click();
    await picks.nth(3).click({ modifiers: ["Shift"] });
    await expect(button("已选 3 项")).toBeVisible();
    await handles.nth(2).click();
    await expect(button("已选 2 项")).toBeVisible();
    await page.locator(".peek").first().click();
    await button("关闭预览").click();
    await expect(button("已选 2 项")).toBeVisible();
    await button("移出").click();
    await button("确认移出").click();
    await expect(cards).toHaveCount(8);
    expect((await a(path)).items).toHaveLength(10);
    await button("撤销更改").click();
    await expect(cards).toHaveCount(10);
    await picks.first().click();
    await button("设为封面").click();
    await picks.nth(1).click();
    await picks.nth(3).click();
    if (browserName === "chromium") {
      const from = await handles.nth(1).boundingBox(),
        to = await handles.first().boundingBox();
      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
      await page.mouse.down();
      await page.mouse.move(to.x + to.width * 0.28, to.y + to.height / 2, {
        steps: 16,
      });
      await expect(page.locator(".drag-preview .full")).toBeVisible();
      await page.mouse.up();
      await expect(cards.first()).toHaveAttribute("data-asset", original[1]);
      await expect(cards.nth(1)).toHaveAttribute("data-asset", original[3]);
    } else {
      await button("下移").click();
    }
    await button("已选 2 项").click();
    await picks.nth(8).click();
    await picks.nth(9).click();
    await button("移出").click();
    await button("确认移出").click();
    await field("名称").fill("早春");
    for (const tag of ["春日", "习作", "春日", "试选"]) {
      await field("标签").fill(tag);
      await field("标签").press("Enter");
    }
    await expect(page.locator(".tag-chip")).toHaveCount(3);
    await expect(field("标签")).toHaveValue("");
    await button("移除标签 试选").click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "取消" })
      .click();
    await expect(button("移除标签 试选")).toBeVisible();
    await button("移除标签 试选").click();
    await button("确认移除").click();
    await expect(page.locator(".tag-chip")).toHaveCount(2);
    if (process.env.YO_LAYOUT)
      await page.screenshot({
        path: join(process.env.YO_LAYOUT, "labels.png"),
      });
    await field("期号（可选）").fill("2");
    const order = await cards.evaluateAll((rows) =>
      rows.map((r) => r.dataset.asset),
    );
    await button("保存").click();
    await expect(page).toHaveURL(url);
    const updated = await a(path);
    expect(updated.items.map((c) => c.id)).toEqual(order);
    expect(updated).toMatchObject({
      cover: original[0],
      title: "早春",
      issue: 2,
      orderMode: "manual",
    });
    expect(updated.tags.sort()).toEqual(["春日", "习作"].sort());
    expect((await a("gallery?view=assets")).items).toHaveLength(10);
    await button("编辑").click();
    await field("名称").fill("早春随笔");
    await button("上传").click();
    await button("保存并上传").click();
    await page
      .locator("input[type=file]:not([webkitdirectory])")
      .setInputFiles({
        name: "追加.png",
        mimeType: "image/png",
        buffer: image,
      });
    await expect(field("分组方式")).toHaveValue("existing:" + cid);
    await button("导入 1 项").click();
    await expect(cards).toHaveCount(9);
    await field("全选").check();
    await expect(button("已选 9 项")).toBeVisible();
    await button("移出").click();
    await button("确认移出").click();
    await expect(cards).toHaveCount(0);
    await expect(button("自动选择")).toHaveAttribute("aria-pressed", "true");
    await button("取消").click();
    await button("放弃更改").click();
    await expect(page).toHaveURL(url);
    expect((await a(path)).items).toHaveLength(9);
    await button("编辑").click();
    await field("名称").fill("未保存的草稿");
    await a(path + "/tags", { tags: ["外部更改"] }, "PUT");
    await button("保存").click();
    await expect(page.getByRole("alert")).toContainText("其他页面修改");
    await expect(field("名称")).toHaveValue("未保存的草稿");
    await button("重新加载").click();
    await button("放弃并重新加载").click();
    await expect(button("移除标签 外部更改")).toBeVisible();
    await button("移除标签 外部更改").click();
    await button("确认移除").click();
    await expect(field("名称")).toHaveValue("早春随笔");
    // 模拟资料写入成功后，标签请求中断。重试时沿用新版本，不丢弃草稿。
    await field("名称").fill("春景");
    await field("标签").fill("午后");
    await page.route(
      "**/api/" + path + "/tags",
      (route) => route.fulfill({ status: 503, json: { message: "请重试" } }),
      { times: 1 },
    );
    await button("保存").click();
    await expect(page.getByRole("alert")).toContainText("部分更改已保存");
    await expect(field("标签")).toHaveValue("午后");
    await button("保存").click();
    await expect(page).toHaveURL(url);
    expect(await a(path)).toMatchObject({ title: "春景", tags: ["午后"] });
    expect(errors).toEqual([]);
  } finally {
    await s.close();
  }
});
