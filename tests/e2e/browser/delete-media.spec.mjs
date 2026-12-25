import { test, expect } from "@playwright/test";
import {
  server,
  client,
  password,
  fixture,
  importFile,
} from "../support/api.mjs";

test("全部媒体卡片菜单可确认删除媒体并清理作品集", async ({ page }) => {
  const s = await server(0);
  const api = client(s.base);
  const login = { username: "deleter", password: password() };
  try {
    await api("setup", { locale: "zh-CN", ...login, encrypted: false });
    await api("sessions", login);
    const image = fixture();
    const first = await importFile(api, image, "海岸-01.png", "");
    const second = await importFile(api, image, "海岸-02.png", "");
    const { id: cid } = await api("collections", { title: "海岸" });
    await api(
      "collections/" + cid + "/items",
      { items: [first, second], revision: 0 },
      "PUT",
    );
    await page.goto(s.base + "/media");
    await page.getByLabel("用户名", { exact: true }).fill(login.username);
    await page.getByLabel("密码", { exact: true }).fill(login.password);
    await page.getByRole("button", { name: "登录", exact: true }).click();
    await page.getByRole("button", { name: "缩略图", exact: true }).click();
    await expect(page.locator(".tile")).toHaveCount(2);
    const tile = page.locator(".tile").filter({ hasText: "海岸-01.png" });
    await tile.getByRole("button", { name: "更多操作" }).click();
    await page.getByRole("menuitem", { name: "删除作品" }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText("删除媒体");
    await expect(dialog).toContainText("海岸-01.png");
    await expect(dialog.locator("img")).toBeVisible();
    await expect(dialog).toContainText(
      "将从作品集「海岸」中移出该媒体，并从图库中永久删除。此操作无法撤销",
    );
    await expect(
      dialog.getByRole("button", { name: "确认移出并删除媒体" }),
    ).toBeVisible();
    await dialog.getByRole("button", { name: "取消" }).click();
    await expect(dialog).toHaveCount(0);
    await tile.getByRole("button", { name: "更多操作" }).click();
    await page.getByRole("menuitem", { name: "删除作品" }).click();
    await page.getByRole("button", { name: "确认移出并删除媒体" }).click();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(page.locator(".tile")).toHaveCount(1);
    await expect(page.locator(".tile")).toContainText("海岸-02.png");
    expect((await api("collections/" + cid)).items.map((x) => x.id)).toEqual([
      second,
    ]);
    expect((await api("gallery?view=assets")).items.map((x) => x.id)).toEqual([
      second,
    ]);

    await page.goto(s.base + "/collections/" + cid + "?view=grid");
    await expect(page.locator(".tile")).toHaveCount(1);
    await page
      .locator(".tile")
      .getByRole("button", { name: "更多操作" })
      .click();
    await expect(page.getByRole("menuitem", { name: "删除作品" })).toHaveCount(
      0,
    );
    await expect(
      page.getByRole("menuitem", { name: "作品详情" }),
    ).toBeVisible();
  } finally {
    await s.close();
  }
});
