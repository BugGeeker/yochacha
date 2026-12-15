import { test, expect } from "@playwright/test";
import {
  server,
  client,
  fixture,
  password,
  publishedBatch,
} from "../support/api.mjs";

for (const fallback of [false, true]) {
  test(
    "弱网瀑布流" + (fallback ? "批次失败改用单图" : "合并请求且保持顺序"),
    async ({ page }) => {
      const s = await server(0);
      try {
        const api = client(s.base);
        const login = { username: "reader", password: password() };
        await api("setup", { locale: "zh-CN", ...login, encrypted: false });
        await api("sessions", login);
        const items = Array.from({ length: 4 }, (_, i) => ({
          group: "new:Book",
          kind: "image",
          name: i + ".png",
        }));
        const batch = await api("imports", {
          request: password(),
          processing: {},
          items,
        });
        const png = fixture();
        for (const id of batch.items)
          await api("imports/" + batch.id + "/items/" + id, png, "PUT");
        await api("imports/" + batch.id + "/commit", {});
        await publishedBatch(api, batch);
        const album = (await api("collections")).items[0];
        const cards = (await api("collections/" + album.id + "/items")).items;
        await page.addInitScript(() =>
          Object.defineProperty(navigator, "connection", {
            value: { saveData: true },
          }),
        );
        await page.goto(s.base + "/collections/" + album.id);
        await page.getByLabel("用户名", { exact: true }).fill(login.username);
        await page.getByLabel("密码", { exact: true }).fill(login.password);
        await page.getByRole("button", { name: "登录", exact: true }).click();
        await expect(page.locator(".read-image img").first()).toHaveJSProperty(
          "naturalWidth",
          604,
        );
        const groups = [],
          singles = [];
        if (fallback)
          await page.route("**/assets/thumbnails?*", (route) =>
            route.fulfill({ status: 404 }),
          );
        page.on("request", (r) => {
          const u = new URL(r.url());
          if (u.pathname.endsWith("/assets/thumbnails"))
            groups.push(u.searchParams.get("versions"));
          if (
            cards.some((c) => u.pathname.endsWith("/variants/" + c.thumbnail))
          )
            singles.push(u.pathname);
        });
        await page
          .locator(".gallery-heading .view-switch button")
          .nth(1)
          .click();
        const images = page.locator(".wall .tile img");
        await expect(images).toHaveCount(4);
        await expect
          .poll(() =>
            images.evaluateAll((imgs) =>
              imgs.every((img) => img.naturalWidth > 0),
            ),
          )
          .toBe(true);
        expect(groups).toEqual([cards.map((c) => c.thumbnail).join(",")]);
        expect(singles.length).toBe(fallback ? 4 : 0);
      } finally {
        await s.close();
      }
    },
  );
}
