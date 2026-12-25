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
    page.setDefaultTimeout(7500);
    const errors = [],
      requests = [];
    page.on("request", (r) => {
      if (r.url().endsWith("/api/favorites/status"))
        requests.push(r.postDataJSON().ids);
    });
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
      const viewer = page.locator("dialog.viewer");
      await expect(tile).toBeVisible();
      const item = (name) => page.getByRole("menuitem", { name, exact: true });
      const icons = page.locator(".lucide-heart, .lucide-bookmark");
      const openMenu = async (scope) => {
        await button("更多操作", scope).click();
        await expect(page.getByRole("menu")).toBeVisible();
        await expect(icons).toHaveCount(2);
        await expect(
          page
            .getByRole("menu")
            .locator("svg.lucide-heart, svg.lucide-bookmark"),
        ).toHaveCount(2);
      };
      const dismiss = async () => {
        await page.keyboard.press("Escape");
        await expect(page.getByRole("menu")).toHaveCount(0);
        await expect(icons).toHaveCount(0);
      };
      await expect(icons).toHaveCount(0);
      await expect(button("更多操作", tile)).toHaveCount(1);
      await shot("before");
      expect(requests).toEqual([]);
      const cover = page.locator(".tile").filter({ hasText: "海岸" });
      await openMenu(cover);
      await expect(item("喜欢")).toBeEnabled();
      await expect(page.getByRole("menuitem")).toHaveText([
        "喜欢",
        "加入收藏夹",
        "编辑作品集",
        "共享作品集",
      ]);
      expect(requests).toEqual([[album]]);
      await shot("menu");
      await dismiss();
      await openMenu(tile);
      await expect(item("作品详情")).toBeVisible();
      await item("喜欢").click();
      await expect(icons).toHaveCount(0);
      await openMenu(tile);
      await expect(item("取消喜欢").locator("svg.filled")).toBeVisible();
      await page.route("**/api/favorites", (route) => route.abort(), {
        times: 1,
      });
      await item("加入收藏夹").click();
      await expect(dialog.getByRole("alert")).toBeVisible();
      await expect(button("保存", dialog)).toBeDisabled();
      await button("重试", dialog).click();
      await expect(
        dialog.getByRole("checkbox", { name: /人像/ }),
      ).toBeVisible();
      await expect(dialog.getByRole("alert")).toHaveCount(0);
      await button("取消", dialog).click();
      await tile.locator(".preview").click();
      await expect(viewer).toBeVisible();
      await expect(button("更多操作", viewer)).toHaveCount(0);
      await expect(button("取消喜欢", viewer)).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await shot("preview");
      await button("收藏到收藏夹", viewer).click();
      await expect(dialog).toHaveRole("dialog");
      await expect(page.locator(".favorite-toast")).toHaveCount(0);
      await expect(dialog.getByLabel("收藏夹名称")).toHaveAttribute(
        "data-slot",
        "input",
      );
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(viewer).toBeVisible();
      await button("收藏到收藏夹", viewer).click();
      await dialog.getByRole("checkbox", { name: /人像/ }).click();
      await dialog.getByLabel("收藏夹名称").fill("年度御姐");
      await page.keyboard.press("ArrowLeft");
      await expect(dialog).toContainText("blue");
      const inputBox = await dialog.getByLabel("收藏夹名称").boundingBox();
      const addBox = await button("新建收藏夹", dialog).boundingBox();
      expect(addBox.x).toBeGreaterThanOrEqual(inputBox.x + inputBox.width);
      expect(addBox.y + addBox.height).toBeCloseTo(
        inputBox.y + inputBox.height,
        0,
      );
      await button("新建收藏夹", dialog).click();
      await expect(
        dialog.getByRole("checkbox", { name: /年度御姐/ }),
      ).toHaveAttribute("aria-checked", "true");
      await shot("dialog");
      await button("保存", dialog).click();
      await expect(dialog).not.toBeVisible();
      await expect(button("收藏到收藏夹", viewer)).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await button("关闭预览").click();
      await openMenu(tile);
      await expect(item("管理收藏").locator("svg.filled")).toBeVisible();
      await shot("saved");
      await dismiss();
      await page.goto(s.base + "/media?view=read");
      const photo = page.locator(".reader .read-image");
      await expect(photo).toBeVisible();
      await expect(icons).toHaveCount(0);
      await photo.click();
      await expect(button("收藏到收藏夹", viewer)).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await button("取消喜欢", viewer).click();
      await expect(button("喜欢", viewer)).toBeEnabled();
      await button("关闭预览").click();
      await expect(photo).toBeVisible();
      await expect(icons).toHaveCount(0);
      await button("缩略图").click();
      await expect(tile).toBeVisible();
      await expect(icons).toHaveCount(0);
      await openMenu(tile);
      await expect(item("喜欢")).toBeEnabled();
      await item("管理收藏").click();
      await expect(
        dialog.getByRole("checkbox", { name: /人像/ }),
      ).toHaveAttribute("aria-checked", "true");
      await button("取消", dialog).click();
      await nav();
      const shelf = page.locator(".favorite-shelf");
      await button("新建收藏夹", shelf).click();
      await dialog.getByLabel("收藏夹名称").fill("   ");
      await expect(button("保存", dialog)).toBeDisabled();
      await button("取消", dialog).click();
      await expect(shelf.getByText("年度御姐")).toBeVisible();
      await expect(tile).toBeVisible();
      await expect(icons).toHaveCount(0);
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
      const select = async (label, option) => {
        const trigger = shelf.getByRole("combobox", {
          name: label,
          exact: true,
        });
        await trigger.click();
        await page.getByRole("option", { name: option, exact: true }).click();
        await expect(trigger).toHaveText(option);
      };
      await expect(shelf.locator(".yo-select-trigger")).toHaveCount(3);
      await select("类型", "图片");
      await expect(button("海岸")).toHaveCount(0);
      await select("来源", "与我共享");
      await expect(tile).toHaveCount(0);
      await select("排序", "名称降序");
      await select("来源", "全部来源");
      await expect(tile).toBeVisible();
      await select("类型", "全部类型");
      await expect(button("海岸")).toBeVisible();
      await expect(page).toHaveURL(/order=reverse/);
      expect(new URL(page.url()).searchParams.has("source")).toBe(false);
      expect(new URL(page.url()).searchParams.has("kind")).toBe(false);
      await select("类型", "图片");
      await page.getByLabel("搜索收藏").fill("blue");
      await page.waitForURL(/filter=/);
      await tile.locator(".preview").click();
      await button("收藏到收藏夹", viewer).click();
      await expect(
        dialog.getByRole("checkbox", { name: /人像/ }),
      ).toHaveAttribute("aria-checked", "true");
      await page.goBack();
      await expect(viewer).toHaveCount(0);
      await expect(dialog).toHaveCount(0);
      await shelf.getByText("年度御姐").click();
      await button("批量移动").click();
      await expect(button("更多操作", tile)).toHaveCount(0);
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
      await page.goto(s.base + "/collections/" + album + "?view=read");
      const heading = page.locator(".gallery-heading");
      const bookmark = button("收藏到收藏夹", heading);
      await expect(bookmark).toHaveAttribute("aria-pressed", "true");
      await expect(button("更多操作", heading)).toHaveCount(0);
      await expect(button("编辑", heading)).toBeVisible();
      await expect(button("共享", heading)).toBeVisible();
      await expect(button("下载作品集（ZIP）", heading)).toBeVisible();
      await shot("album");
      await button("喜欢", heading).click();
      await expect(button("取消喜欢", heading)).toBeEnabled();
      await button("缩略图", heading).click();
      await expect(button("缩略图", heading)).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await expect(button("更多操作", heading)).toHaveCount(0);
      await expect(button("取消喜欢", heading)).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await bookmark.click();
      await expect(dialog).toContainText("海岸");
      await dialog.getByRole("checkbox", { name: /人像/ }).click();
      await button("保存", dialog).click();
      await expect(bookmark).toHaveAttribute("aria-pressed", "false");
      await button("取消喜欢", heading).click();
      await expect(button("喜欢", heading)).toBeEnabled();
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
    await page
      .locator(".tile")
      .getByRole("button", { name: "更多操作" })
      .click();
    await expect(page.getByRole("menuitem")).toHaveText([
      "取消喜欢",
      "加入收藏夹",
    ]);
    await page.keyboard.press("Escape");
    await page.locator(".tile .preview").click();
    await expect(page.locator("dialog.viewer video")).toBeVisible();
    await expect(
      page.locator("dialog.viewer .favorite-actions button"),
    ).toHaveCount(2);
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
      await expect(
        page.locator(".favorite-shelf .yo-select-trigger"),
      ).toHaveCount(3);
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
