import { test, expect } from "@playwright/test";
import { join } from "node:path";
import { client, server, password, publishedBatch } from "../support/api.mjs";

import { pdf } from "../support/pdf.mjs";
test.use({ hasTouch: true });

test("多选合并，编辑资料，批量移动及拆分保留", async ({ page }) => {
  const s = await server(0);
  const api = client(s.base);
  const login = { username: "organizer", password: password() };
  const button = (name) => page.getByRole("button", { name, exact: true });
  const dialog = page.getByRole("dialog");
  const discard = page.getByRole("alertdialog");
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(9000);
  const shot = async (name) => {
    if (process.env.YO_LAYOUT)
      await page.screenshot({
        path: join(process.env.YO_LAYOUT, "organize-" + name + ".png"),
      });
  };
  try {
    await api("setup", { locale: "en-US", ...login, encrypted: false });
    await api("sessions", login);

    const batch = await api("imports", {
      request: password(),
      processing: {},
      items: ["画册", "画册", "画集", "习作", "风景"].map((name, i) => ({
        name: "绘画-" + i + ".pdf",
        kind: "pdf",
        group: "new:" + name,
      })),
    });
    for (const [i, id] of batch.items.entries())
      await api("imports/" + batch.id + "/items/" + id, pdf(5 + i), "PUT");
    await api("imports/" + batch.id + "/commit", {});
    await publishedBatch(api, batch);
    const albums = (await api("collections")).items;
    const id = albums.find((x) => x.title === "画册").id;
    const path = "/collections/" + id;
    const other = albums.find((x) => x.title === "画集").id;
    const third = albums.find((x) => x.title === "习作").id;
    const cover = (await api("collections/" + third)).items[0].id;
    for (const [album, creators] of [
      [id, ["林舟"]],
      [other, ["江南", "林舟"]],
      [third, ["小舟"]],
    ]) {
      const { revision, title } = await api("collections/" + album);
      await api("collections/" + album, { revision, title, creators }, "PATCH");
    }
    const guest = { username: "guest", password: password() };
    const reader = client(s.base);
    await api("admin/users", guest);
    await reader("sessions", guest);
    await reader("me/password", { password: password() });
    const sharePath = "collections/" + id + "/shares";
    const grant = await api(sharePath, { username: "guest" });
    await page.goto(s.base);
    await page.getByLabel("用户名", { exact: true }).fill(login.username);
    await page.getByLabel("密码", { exact: true }).fill(login.password);
    await button("登录").click();
    await button("选择作品集").click();
    const search = page.getByLabel("搜索名称或创作者", { exact: true });
    await search.fill("画");
    await expect(button("习作")).toHaveCount(0);
    await button("画册").press("Space");
    await button("画集").click();
    await search.fill("习作");
    await button("习作").click();
    await search.fill("");
    await expect(button("画册")).toHaveAttribute("aria-pressed", "true");
    await expect(button("风景")).toBeVisible();
    await shot("selection");
    await page.setViewportSize({ width: 320, height: 640 });
    await button("合并作品集").tap();
    await expect(button("确认合并")).toBeEnabled();
    await shot("compact");
    await button("编辑合并后资料").tap();
    await dialog
      .getByLabel("作品集名称", { exact: true })
      .fill("Collection".repeat(10));
    await expect(button("确认合并")).toBeEnabled();
    expect(
      await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    ).toBe(true);
    await dialog.getByRole("button", { name: "取消", exact: true }).tap();
    await expect(discard).toContainText("画册");
    await discard.getByRole("button", { name: "放弃更改" }).tap();
    await expect(discard).toHaveCount(0);
    await expect(dialog).toHaveCount(0);
    expect((await api("collections")).items).toHaveLength(4);
    await page.setViewportSize({ width: 1280, height: 720 });
    await button("合并作品集").click();
    await expect(button("确认合并")).toBeEnabled();
    await expect(dialog.getByText(/目标已共享给 1 人/)).toBeVisible();
    await shot("merge");
    await button("编辑合并后资料").click();
    const title = dialog.getByLabel("作品集名称", { exact: true });
    await expect(title).toHaveValue("画册");
    // A second session changes the same target while editing. A new
    // keystroke must not silently approve sharing or overwrite new metadata.
    const latest = await api(path.slice(1));
    await api(
      path.slice(1),
      { title: latest.title, revision: latest.revision, issue: 7 },
      "PATCH",
    );
    await api(sharePath + "/" + grant.id, undefined, "DELETE");
    await api(sharePath, { username: "guest" });
    await title.fill("未确认的新标题");
    await expect(dialog.getByRole("alert")).toContainText("共享范围已变化");
    await expect(button("确认合并")).toHaveCount(0);
    await button("重置草稿并重新预览").click();
    await expect(discard).toContainText("画册");
    await discard.getByRole("button", { name: "取消" }).click();
    await expect(title).toHaveValue("未确认的新标题");
    await button("重置草稿并重新预览").click();
    await discard.getByRole("button", { name: "放弃更改" }).click();
    await expect(button("确认合并")).toBeEnabled();
    await expect(dialog.locator(".recipients")).toContainText("guest");
    await button("编辑合并后资料").click();
    await expect(
      dialog.getByLabel("期号（可选）", { exact: true }),
    ).toHaveValue("7");
    await title.fill("");
    await dialog.locator(".pick").nth(1).click();
    await expect(button("确认合并")).toBeEnabled();
    await dialog.locator(".pick").first().click();
    await button("编辑合并后资料").click();
    await expect(title).toHaveValue("");
    await title.fill("年度作品");
    await button("江南 · 林舟").click();
    await dialog.getByLabel("期号（可选）", { exact: true }).fill("3");
    await button("选择封面").click();
    await dialog.getByRole("button", { name: "习作", exact: true }).click();
    await expect(dialog.locator(".option")).toHaveCount(1);
    await dialog.locator(".option").last().click();
    await expect(title).toHaveValue("年度作品");
    await expect(button("确认合并")).toBeEnabled();
    await shot("editor");
    await button("确认合并").click();
    await button("查看作品集").click();
    await expect(page).toHaveURL(new RegExp(path));
    const saved = await api(path.slice(1));
    expect(saved.title).toBe("年度作品");
    expect(saved.issue).toBe(3);
    expect(saved.items.length).toBe(4);
    expect(saved.cover).toBe(cover);
    expect(saved.creators.map((x) => x.name)).toEqual(["江南", "林舟"]);
    await page.goto(s.base + path + "/edit");
    const picks = page.locator(".sort-item .pick");
    await expect(picks).toHaveCount(4);
    await page.getByLabel("名称", { exact: true }).fill("草稿已保存");
    await picks.nth(0).click();
    await picks.nth(1).click();
    await button("移动到…").click();
    await button("保存并继续").click();
    await dialog.locator(".option").filter({ hasText: "风景" }).click();
    await expect(button("确认移动")).toBeEnabled();
    await expect(dialog.getByRole("checkbox")).toHaveAttribute(
      "aria-checked",
      "false",
    );
    await shot("move");
    // A failed source refresh must not allow edits against the old member list.
    await page.route("**/api" + path, (route) => route.abort("failed"), {
      times: 1,
    });
    await button("确认移动").click();
    await expect(button("查看作品集")).toBeVisible();
    await dialog
      .locator("footer")
      .getByRole("button", { name: "关闭" })
      .click();
    await expect(button("解散作品集")).toBeDisabled();
    await button("重新加载").click();
    await expect(picks).toHaveCount(2);
    expect((await api(path.slice(1))).title).toBe("草稿已保存");
    await page.setViewportSize({ width: 360, height: 740 });
    await picks.first().click();
    await button("移动到…").click();
    await button("拆分为新作品集").click();
    await title.fill("新版画");
    await expect(dialog.getByRole("checkbox")).toHaveAttribute(
      "aria-checked",
      "false",
    );
    await dialog.getByRole("checkbox").tap();
    await expect(button("新建并加入")).toBeEnabled();
    await shot("split");
    expect(
      await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    ).toBe(true);
    await page.route(
      "**/collections/organize/commit",
      async (route) => {
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        await route.abort("failed");
      },
      { times: 1 },
    );
    await button("新建并加入").tap();
    await button("核对结果").tap();
    await expect(button("查看作品集")).toBeVisible();
    expect((await api(path.slice(1))).items).toHaveLength(2);
    const created = (await api("collections")).items.filter(
      (x) => x.title === "新版画",
    );
    expect(created).toHaveLength(1);
    expect((await api("collections/" + created[0].id)).items).toHaveLength(1);
    expect(errors).toEqual([]);
  } catch (e) {
    await shot("error");
    throw e;
  } finally {
    await s.close();
  }
});
