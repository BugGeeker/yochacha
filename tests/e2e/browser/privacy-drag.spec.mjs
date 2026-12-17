import { test, expect } from "@playwright/test";
import {
  server,
  client,
  password,
  fixture,
  loginBody,
  importFile,
} from "../support/api.mjs";

async function gallery(page, s) {
  const api = client(s.base);
  const login = { username: "gallery", password: password() };
  await api("setup", { ...login, locale: "zh-CN", encrypted: false });
  await api("sessions", login);
  const png = fixture();
  await importFile(api, png, "test.png", "new:测试");
  const album = (await api("collections")).items[0].id;
  await page.request.post(s.base + "/api/sessions", {
    headers: { "x-yochacha": "1" },
    data: await loginBody(s.base, login),
  });
  await page.goto(s.base + "/media?view=grid");
  await expect(page.locator(".tile img")).toBeVisible();
  return { api, png, edit: s.base + "/collections/" + album + "/edit" };
}

test("顶部按钮默认快速隐藏，系统设置切换模糊，快捷键始终隐藏画廊", async ({
  page,
}) => {
  const s = await server(0);
  try {
    const { api, edit } = await gallery(page, s);
    const button = (name) => page.getByRole("button", { name, exact: true });
    const image = page.locator(".tile img");
    const setting = page.getByRole("combobox", { name: "顶部按钮行为" });
    const save = async (label, action) => {
      await setting.click();
      await page.getByRole("option", { name: label, exact: true }).click();
      await button("保存设置").click();
      await expect(page.getByText("已保存", { exact: true })).toBeVisible();
      await expect
        .poll(async () => (await api("status")).privacyAction)
        .toBe(action);
    };
    await expect(button("模糊图片")).toHaveCount(0);
    await button("快速隐藏").click();
    await button("继续浏览").click();
    await button("设置").click();
    await expect(setting).toContainText("快速隐藏");
    await save("模糊图片", "blur");
    await button("返回图库").click();
    await expect(button("快速隐藏")).toHaveCount(0);
    await expect(image).toHaveCSS("filter", "none");
    await button("模糊图片").click();
    await expect(image).toHaveCSS("filter", "blur(24px)");
    await page.reload();
    await expect(image).toHaveCSS("filter", "blur(24px)");
    await page.keyboard.press("Shift+Escape");
    await button("继续浏览").click();
    await page.goto(edit);
    await expect(button("快速隐藏")).toHaveCount(0);
    await button("显示图片").click();
    await expect(page.locator(".sort-item img").first()).toHaveCSS(
      "filter",
      "none",
    );
    await button("模糊图片").click();
    await page.goto(s.base + "/settings");
    await save("快速隐藏", "hide");
    await button("返回图库").click();
    await expect(button("快速隐藏")).toBeVisible();
    await expect(button("显示图片")).toHaveCount(0);
    await expect(page.locator("html")).not.toHaveClass(/images-hidden/);
  } finally {
    await s.close();
  }
});

test("带文件的页内拖放不导入，取消或移除拖动源后仍接受外部文件", async ({
  page,
}) => {
  const s = await server(0);
  try {
    const { png, edit } = await gallery(page, s);
    const dialog = page.getByRole("dialog", { name: "导入作品" });
    // 各浏览器传递页内图片文件的条件不同，显式构造带 Files 的拖放数据。
    async function drag(selector, mode) {
      await page.locator(selector).evaluate(
        (target, { mode, data }) => {
          const dt = new DataTransfer();
          dt.items.add(
            new File(
              [Uint8Array.from(atob(data), (c) => c.charCodeAt(0))],
              "photo.png",
              { type: "image/png" },
            ),
          );
          const send = (node, type) =>
            node.dispatchEvent(
              new DragEvent(type, {
                bubbles: true,
                cancelable: true,
                dataTransfer: dt,
              }),
            );
          const source = document.querySelector(".tile img, .sort-item img");
          if (mode === "cancel") {
            source.addEventListener("dragstart", (e) => e.preventDefault(), {
              once: true,
            });
            send(source, "dragstart");
            return;
          }
          if (mode === "removed") {
            const temp = source.cloneNode();
            target.append(temp);
            send(temp, "dragstart");
            temp.remove();
            return;
          }
          if (mode === "internal") send(source, "dragstart");
          send(target, "dragover");
          send(target, "drop");
          if (mode === "internal") send(source, "dragend");
        },
        { mode, data: png.toString("base64") },
      );
    }
    const submit = (count) =>
      dialog.getByRole("button", {
        name: "导入 " + count + " 项",
        exact: true,
      });
    for (const root of [".studio", ".edit-page"]) {
      if (root === ".edit-page") {
        await page.goto(edit);
        await expect(page.locator(".sort-item img").first()).toBeVisible();
      }
      await drag(root, "internal");
      await expect(dialog).toHaveCount(0);
      await drag(root, root === ".studio" ? "cancel" : "removed");
      await drag(root, "external");
      await expect(submit(1)).toBeEnabled();
      await drag(".import-panel", "internal");
      await drag(".import-panel", "external");
      await expect(submit(2)).toBeEnabled();
      await dialog.getByRole("button", { name: "取消导入" }).click();
      await expect(dialog).toHaveCount(0);
    }
  } finally {
    await s.close();
  }
});
