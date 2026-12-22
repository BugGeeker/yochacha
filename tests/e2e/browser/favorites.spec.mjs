import { test, expect } from "@playwright/test";
import { join } from "node:path";
import {
  server,
  client,
  password,
  fixture,
  importFile,
} from "../support/api.mjs";

for (const width of [1280, 375]) {
  test("收藏、独立喜欢、多夹及移动 " + width, async ({ page }) => {
    const s = await server(0),
      api = client(s.base);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const button = (name, scope = page) =>
      scope.getByRole("button", { name, exact: true });
    const shot = async (name) => {
      if (process.env.YO_LAYOUT)
        await page.screenshot({
          path: join(
            process.env.YO_LAYOUT,
            "favorites-" + width + "-" + name + ".png",
          ),
        });
    };
    const nav = async () => {
      if (width < 600) await button("打开导航").click();
      await button("我的收藏").click();
    };
    try {
      await page.setViewportSize({ width, height: 830 });
      const login = { username: "collector", password: password() };
      await api("setup", { ...login, locale: "zh-CN", encrypted: false });
      await api("sessions", login);
      const image = await importFile(api, fixture(), "blue.png", "");
      const album = (await api("collections", { title: "海岸" })).id;
      const folder = (await api("favorites", { name: "人像" })).id;
      await page.goto(s.base);
      await page.getByLabel("用户名", { exact: true }).fill(login.username);
      await page.getByLabel("密码", { exact: true }).fill(login.password);
      await button("登录").click();
      const tile = page.locator(".tile").filter({ hasText: "blue" });
      const dialog = page.locator(".favorite-dialog");
      await expect(tile).toBeVisible();
      await shot("before");
      await button("喜欢", tile).click();
      await expect(button("取消喜欢", tile)).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await button("收藏到收藏夹", tile).click();
      await dialog.getByRole("checkbox", { name: /人像/ }).click();
      await dialog.getByLabel("收藏夹名称").fill("年度御姐");
      await button("新建收藏夹", dialog).click();
      await expect(
        dialog.getByRole("checkbox", { name: /年度御姐/ }),
      ).toHaveAttribute("aria-checked", "true");
      await shot("dialog");
      await button("保存", dialog).click();
      await expect(dialog).not.toBeVisible();
      await expect(button("收藏到收藏夹", tile)).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await button("取消喜欢", tile).click();
      await expect(button("喜欢", tile)).toBeEnabled();
      await nav();
      const shelf = page.locator(".favorite-shelf");
      await expect(shelf.getByText("年度御姐")).toBeVisible();
      await expect(tile).toBeVisible();
      await expect(
        page.locator(".folder").filter({ hasText: "我喜欢的作品" }),
      ).toContainText("0 项作品");
      await shot("shelf");
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
        .toBeLessThanOrEqual(width);
      await api("favorites/change", {
        id: album,
        kind: "collection",
        add: [folder],
        remove: [],
      });
      await expect(button("海岸")).toBeVisible();
      await page.getByLabel("类型", { exact: true }).selectOption("image");
      await expect(button("海岸")).toHaveCount(0);
      await page.getByLabel("搜索收藏").fill("blue");
      await page.waitForURL(/filter=/);
      await tile.locator(".preview").click();
      const viewer = page.locator("dialog.viewer");
      await button("收藏到收藏夹", viewer).click();
      await expect(
        dialog.getByRole("checkbox", { name: /人像/ }),
      ).toHaveAttribute("aria-checked", "true");
      await button("取消", dialog).click();
      await button("关闭预览").click();
      await shelf.getByText("年度御姐").click();
      await button("批量移动").click();
      await tile.locator(".preview").click();
      await button("移动").click();
      await dialog.getByRole("checkbox", { name: /人像/ }).click();
      await button("移动", dialog).click();
      await expect(page.getByText("还没有收藏")).toBeVisible();
      await button("更多操作", shelf).click();
      await page.getByRole("menuitem", { name: "重命名收藏夹" }).click();
      await dialog.getByLabel("收藏夹名称").fill("新收藏");
      await button("保存", dialog).click();
      await expect(
        shelf.getByRole("heading", { name: "新收藏" }),
      ).toBeVisible();
      await button("更多操作", shelf).click();
      await page.getByRole("menuitem", { name: "删除收藏夹" }).click();
      await button("删除收藏夹", dialog).click();
      await expect(shelf.getByText("全部收藏")).toBeVisible();
      await shelf.getByText("人像").click();
      await button("更多操作", tile).click();
      await page.getByRole("menuitem", { name: "从此收藏夹移除" }).click();
      await expect(tile).toHaveCount(0);
      expect(errors).toEqual([]);
      expect(await api("assets/" + image + "/playback")).toBeTruthy();
    } finally {
      await s.close();
    }
  });
}

test("撤销共享后关闭已打开的视频，移除封面与搜索结果", async ({ page }) => {
  const s = await server(0),
    admin = client(s.base),
    reader = client(s.base);
  const owner = { username: "owner", password: password() },
    guest = { username: "guest", password: password() };
  try {
    await admin("setup", { ...owner, locale: "zh-CN", encrypted: false });
    await admin("sessions", owner);
    await admin("admin/users", guest);
    await reader("sessions", guest);
    guest.password = password();
    await reader("me/password", { password: guest.password });
    await reader("sessions", guest);
    const video = await importFile(
      admin,
      fixture(true),
      "sea.mp4",
      "new:海岸",
      "video",
    );
    const album = (await admin("collections")).items[0].id;
    const path = "collections/" + album + "/shares";
    const grant = (await admin(path, { username: guest.username })).id;
    const likes = (await reader("favorites"))[0].id;
    await reader("favorites/change", {
      id: video,
      kind: "video",
      add: [likes],
      remove: [],
      grant,
    });
    await page.goto(s.base);
    await page.getByLabel("用户名", { exact: true }).fill(guest.username);
    await page.getByLabel("密码", { exact: true }).fill(guest.password);
    await page.getByRole("button", { name: "登录", exact: true }).click();
    await page.getByRole("button", { name: "我的收藏", exact: true }).click();
    await expect(page.locator(".folder img")).toBeVisible();
    await page.locator(".tile .preview").click();
    await expect(page.locator("dialog.viewer video")).toBeVisible();
    await admin(path + "/" + grant, undefined, "DELETE");
    await expect(page.locator("dialog.viewer")).toHaveCount(0);
    await expect(page.locator(".tile, .folder img")).toHaveCount(0);
    await expect(page.locator(".folder")).toContainText("0 项作品");
    await expect(page.getByText("还没有收藏")).toBeVisible();
  } finally {
    await s.close();
  }
});

test("手机五种语言下展示当前账号的收藏夹", async ({ page }) => {
  const s = await server(0),
    api = client(s.base);
  try {
    const login = { username: "languages", password: password() };
    await api("setup", { ...login, locale: "zh-CN", encrypted: false });
    await api("sessions", login);
    const image = await importFile(api, fixture(), "profile.png", "new:旅行");
    const likes = (await api("favorites"))[0].id;
    await api("favorites/change", {
      id: image,
      kind: "image",
      add: [likes],
      remove: [],
    });
    await page.setViewportSize({ width: 360, height: 795 });
    await page.goto(s.base);
    await page.getByLabel("用户名", { exact: true }).fill(login.username);
    await page.getByLabel("密码", { exact: true }).fill(login.password);
    await page.getByRole("button", { name: "登录", exact: true }).click();
    await expect(page.locator(".tile").first()).toBeVisible();
    for (const [locale, label] of [
      ["zh-CN", "我喜欢的作品"],
      ["zh-TW", "我喜歡的作品"],
      ["en-US", "Liked works"],
      ["ja-JP", "いいねした作品"],
      ["ko-KR", "좋아요한 작품"],
    ]) {
      const response = await page.request.patch(s.base + "/api/me/language", {
        headers: { "x-yochacha": "1" },
        data: { locale },
      });
      expect(response.ok()).toBeTruthy();
      await page.goto(s.base + "/favorites");
      await expect(page.locator(".folder")).toContainText(label);
      await expect(page.locator(".tile")).toHaveCount(1);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(360);
      await page.locator(".tile .preview").click();
      const viewer = page.locator("dialog.viewer");
      await expect(viewer.locator("header .btn").first()).toBeVisible();
      expect(
        await viewer.locator("header").evaluate((el) => el.scrollWidth),
        locale,
      ).toBeLessThanOrEqual(360);
    }
  } finally {
    await s.close();
  }
});
