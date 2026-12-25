import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  client,
  fixture,
  importFile,
  password,
  publishedBatch,
  server,
} from "../support/api.mjs";

test("整集和编辑多选都交给浏览器下载，取消不丢失选择或草稿", async ({
  page,
}) => {
  const s = await server(0);
  const a = client(s.base),
    login = { username: "gallery", password: password() };
  const button = (name) => page.getByRole("button", { name, exact: true });
  const zip = button("下载作品集（ZIP）");
  const dialog = page.getByRole("dialog");
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const shot = async (name) => {
    if (process.env.YO_LAYOUT)
      await page.screenshot({
        path: join(process.env.YO_LAYOUT, "zip-" + name + ".png"),
      });
  };
  async function save(trigger) {
    const [file] = await Promise.all([
      page.waitForEvent("download", { timeout: 12000 }),
      trigger.click(),
    ]);
    expect(await file.failure()).toBeNull();
    return {
      name: file.suggestedFilename(),
      data: await readFile(await file.path()),
    };
  }
  try {
    await a("setup", { locale: "en-US", ...login, encrypted: false });
    await a("sessions", login);
    const image = fixture();
    const batch = await a("imports", {
      processing: {},
      request: password(),
      items: ["春", "夏", "冬"].map((name) => ({
        kind: "image",
        name: name + ".png",
        group: "new:四季",
      })),
    });
    for (const id of batch.items)
      await a("imports/" + batch.id + "/items/" + id, image, "PUT");
    await a("imports/" + batch.id + "/commit", {});
    await publishedBatch(a, batch);
    const cid = (await a("collections")).items[0].id;
    await page.goto(s.base + "/collections/" + cid);
    await page.getByLabel("用户名", { exact: true }).fill(login.username);
    await page.getByLabel("密码", { exact: true }).fill(login.password);
    await button("登录").click();
    await expect(zip).toBeVisible();
    await expect(zip).toHaveText("");
    await expect(zip.locator("svg")).toBeVisible();
    const size = async (width) => {
      await page.setViewportSize({ width, height: 750 });
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBe(width);
    };
    for (const w of [1024, 390, 360, 320]) {
      await size(w);
      await expect(zip.locator("svg")).toBeVisible();
      await shot("browse-" + w);
    }
    await size(1024);
    await zip.click();
    await expect(dialog).toContainText("3 项作品");
    await expect(dialog).toContainText("文件合计");
    await expect(dialog).toHaveAccessibleDescription(/四季\.zip.*3 项作品/);
    const cancel = dialog.getByRole("button", { name: "取消" });
    await expect(cancel).toBeFocused();
    await shot("confirm");
    const path = "**/api/collections/" + cid + "/downloads";
    let requests = 0;
    const paused = async (route) => {
      if (++requests === 1)
        return route.fulfill({ json: { prepared: image.length } });
      // The pending request is deliberately left for the client to abort.
      await route.request().response();
    };
    await page.route(path, paused);
    try {
      await button("下载 ZIP").click();
      await expect(dialog.getByRole("progressbar")).toBeVisible();
      const cancelled = page.waitForEvent("requestfailed", (req) =>
        req.url().endsWith("/downloads"),
      );
      await cancel.click();
      await cancelled;
      await expect(dialog).toHaveCount(0);
      await expect(page.locator(".download-notice")).toHaveCount(0);
    } finally {
      await page.unroute(path, paused);
    }
    await zip.click();
    await expect(dialog).toContainText("文件合计");
    await expect(dialog.getByRole("progressbar")).toHaveCount(0);
    // Simulate the first slice of a legacy checksum. Continuation must use the
    // same confirmation, without another click or an extra browser download.
    let firstConfirmation;
    await page.route(path, async (route) => {
      const body = route.request().postDataJSON();
      if (!firstConfirmation) {
        firstConfirmation = body;
        return route.fulfill({ json: { prepared: image.length } });
      }
      expect(body).toEqual(firstConfirmation);
      return route.continue();
    });
    const all = await save(button("下载 ZIP"));
    expect(firstConfirmation).toBeTruthy();
    await page.unroute(path);
    expect(all.name).toBe("四季.zip");
    expect(all.data.includes("003-冬.png")).toBeTruthy();
    await expect(
      page.getByRole("status").filter({ hasText: "下载已交给浏览器" }),
    ).toBeVisible();
    await expect(page.locator(".toast-stack .download-notice")).toHaveCSS(
      "background-color",
      "rgb(28, 29, 33)",
    );
    await button("缩略图").click();
    await zip.click();
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    await button("编辑").click();
    const picks = page.locator(".pick"),
      dl = button("下载");
    await expect(picks).toHaveCount(3);
    await expect(dl).toHaveCount(0);
    const name = page.getByLabel("名称", { exact: true });
    await name.fill("草稿标题");
    await picks.nth(2).click();
    const one = await save(dl);
    expect(one.data.equals(image)).toBeTruthy();
    await expect(dialog).toHaveCount(0);
    await picks.first().click();
    for (const w of [1024, 390, 360, 320]) {
      await size(w);
      await expect(dl.locator("svg")).toBeVisible();
      await shot("edit-" + w);
    }
    await dl.click();
    await expect(dialog).toContainText("2 项作品");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(page.locator(".chosen")).toHaveCount(2);
    await dl.click();
    const some = await save(button("下载 ZIP"));
    expect(some.name).toBe("四季-已选2项.zip");
    expect(some.data.includes("001-春.png")).toBeTruthy();
    expect(some.data.includes("002-冬.png")).toBeTruthy();
    expect(some.data.includes("夏.png")).toBeFalsy();
    await size(1024);
    await expect(name).toHaveValue("草稿标题");
    expect((await a("collections/" + cid)).title).toBe("四季");
    await page.getByRole("checkbox", { name: "全选", exact: true }).check();
    await dl.click();
    await expect(dialog).toContainText("3 项作品");
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    await dl.click();
    await expect(dialog).toContainText("3 项作品");
    // A background import invalidates the open editor and its confirmation.
    await importFile(a, image, "秋.png", "existing:" + cid);
    await expect(dialog).toHaveCount(0);
    await expect(dl).toBeDisabled();
    await expect(page.locator(".chosen")).toHaveCount(3);
    await expect(name).toHaveValue("草稿标题");
    expect(errors).toEqual([]);
  } finally {
    await s.close();
  }
});
