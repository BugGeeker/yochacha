import { publishedBatch } from "../support/api.mjs";
import { test, expect } from "@playwright/test";
import { server, client, password, fixture } from "../support/api.mjs";
test.use({ hasTouch: true });
test("封面选择与移动端回顶、刷新和历史位置", async ({ page }) => {
  const s = await server(
      process.env.YO_BROWSER === "firefox"
        ? 4470
        : process.env.YO_BROWSER === "webkit"
          ? 4471
          : 4472,
    ),
    a = client(s.base),
    login = { username: "gallery", password: password() };
  const button = (name) =>
    page.getByRole("button", { name, exact: true }).first();
  const floating = page.locator(".back-to-top");
  const fill = page.locator(".reading-fill");
  const fraction = () =>
    fill.evaluate(
      (el) => el.getBoundingClientRect().width / el.parentElement.clientWidth,
    );
  const range = () =>
    page.evaluate(
      () =>
        document.documentElement.scrollHeight -
        document.documentElement.clientHeight,
    );
  const y = () => page.evaluate(() => window.scrollY);
  const move = async (n) => {
    await page.evaluate(
      (n) =>
        new Promise((resolve) => {
          scrollTo(0, n);
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        }),
      n,
    );
  };
  try {
    await a("setup", { locale: "en-US", ...login, encrypted: false });
    await a("sessions", login);
    const items = Array.from({ length: 30 }, (_, i) => ({
      kind: "image",
      group: "new:窗边",
      name: i + ".png",
    }));
    const batch = await a("imports", {
        processing: {},
        request: password(),
        items,
      }),
      image = fixture();
    for (const id of batch.items)
      await a("imports/" + batch.id + "/items/" + id, image, "PUT");
    await a("imports/" + batch.id + "/commit", {});
    await publishedBatch(a, batch);
    const p = "collections/" + (await a("collections")).items[0].id;
    await page.goto(s.base);
    await page.getByLabel("用户名", { exact: true }).fill(login.username);
    await page.getByLabel("密码", { exact: true }).fill(login.password);
    await button("登录").click();
    await button("更多操作").click();
    await page.getByRole("menuitem", { name: "编辑作品集" }).click();
    await expect(button("自动选择")).toHaveAttribute("aria-pressed", "true");
    await button("手动选择").click();
    await page.locator(".sort-handle").nth(1).click();
    await button("保存").click();
    await expect(page).toHaveURL(s.base + "/");
    expect((await a(p)).cover).toBe(batch.items[1]);
    await button("窗边").click();
    await expect(page.locator(".reader article")).toHaveCount(30);
    const verifyReturn = async (selector) => {
      const first = page.locator(selector).first();
      await expect
        .poll(() => first.evaluate((img) => img.naturalWidth))
        .toBeGreaterThan(0);
      const node = await first.elementHandle();
      const src = await first.getAttribute("src");
      await move(2500);
      await expect(first).not.toBeInViewport();
      await move(0);
      await expect(first).toBeInViewport();
      expect(await first.evaluate((img, old) => img === old, node)).toBe(true);
      await expect(first).toHaveAttribute("src", src);
      await node.dispose();
    };
    await page.setViewportSize({ width: 390, height: 844 });
    await verifyReturn(".reader article:first-child img:not(.read-preview)");
    for (const [width, height] of [
      [320, 620],
      [390, 844],
      [768, 960],
      [844, 390],
      [1280, 800],
    ]) {
      await page.setViewportSize({ width, height });
      await move(3 * height);
      await expect(
        page.locator(".reader footer, .reader [data-kind=image] .video-expand"),
      ).toHaveCount(0);
      const gaps = await page
        .locator(".reader .sheet")
        .evaluateAll((nodes) =>
          nodes
            .slice(1)
            .map(
              (el, i) =>
                el.getBoundingClientRect().top -
                nodes[i].getBoundingClientRect().bottom,
            ),
        );
      const gap = width <= 600 ? 4 : 8;
      // Firefox can report fractional CSS pixels for adjacent bounding boxes.
      expect(gaps).toHaveLength(29);
      for (const measured of gaps) expect(measured).toBeCloseTo(gap, 2);
      await expect
        .poll(() =>
          page
            .locator(".reader .read-image img:not(.read-preview)")
            .evaluateAll(
              (images, spacing) =>
                images.some(
                  (img, i) =>
                    i > 0 &&
                    img.naturalWidth &&
                    images[i - 1].naturalWidth &&
                    Math.abs(
                      img.getBoundingClientRect().top -
                        images[i - 1].getBoundingClientRect().bottom -
                        spacing,
                    ) < 0.005,
                ),
              gap,
            ),
        )
        .toBe(true);

      if (width <= 870) {
        await expect(button("返回").getByText("返回")).toBeHidden();
        await expect(button("返回")).toHaveCSS("width", "44px");
        await expect(button("返回")).toHaveCSS("height", "44px");
        const expected = (await y()) / (await range());
        await expect.poll(fraction).toBeCloseTo(expected, 3);
        expect(await fill.evaluate((el) => el.offsetHeight === 3)).toBe(true);
      } else {
        await expect(fill).toBeHidden();
        await expect(button("返回").getByText("返回")).toBeVisible();
      }
      await expect(floating).toBeHidden();
      await move(3 * height - 7);
      await expect(floating).toBeHidden();
      await move(3 * height - 60);
      await expect(floating).toBeVisible();
      const box = await floating.boundingBox();
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.x + box.width).toBeLessThan(width);
      expect(box.y + box.height).toBeLessThan(height);
      await move(3 * height);
      await expect(floating).toBeHidden();
    }
    await move(2180);
    await expect(page).toHaveURL(/#at-/);
    await floating.focus();
    await page.waitForTimeout(2100);
    await expect(floating).toBeVisible();
    await floating.press("Enter");
    await expect(page).toHaveURL(s.base + "/" + p);
    await page.reload();
    await expect(page.locator(".reader article")).toHaveCount(30);
    await expect.poll(y).toBe(0);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(fraction).toBe(0);
    await move(await range());
    await expect.poll(fraction).toBeCloseTo(1, 3);
    await move((await range()) / 2);
    await expect.poll(fraction).toBeCloseTo(0.5, 3);
    await expect(page).toHaveURL(/#at-/);
    await page.reload();
    await expect.poll(fraction).toBeCloseTo(0.5, 2);
    await move(0);
    await expect.poll(fraction).toBe(0);
    await button("缩略图").click();
    await expect(page).toHaveURL(/view=grid/);
    await expect(fill).toHaveCount(1);
    await expect(page.locator(".preview").first()).toBeVisible();
    await verifyReturn(".tile:first-child img");
    await move(1720);
    await expect(page.locator(".toolbar")).toHaveClass(/collapsed/);
    await move(1600);
    await expect(floating).toBeVisible();
    await button("打开导航").click();
    await expect(floating).toBeHidden();
    await button("全部媒体").click();
    await expect(page).toHaveURL(/media$/);
    await expect(page.locator(".preview").first()).toBeVisible();
    await move(1720);
    await move(1600);
    await expect(floating).toBeVisible();
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await floating.click();
    await page.reload();
    await expect(page.locator(".preview").first()).toBeVisible();
    await expect.poll(y).toBe(0);
    await page.goBack();
    await expect(page).toHaveURL(/view=grid/);
    await expect.poll(y).toBeGreaterThan(1500);
    await expect(floating).toBeHidden();
    const b = client(s.base),
      guest = { username: "second", password: password() };
    await a("admin/users", guest);
    await b("sessions", guest);
    guest.password = password();
    await b("me/password", { password: guest.password });
    await b("sessions", guest);
    for (let i = 0; i < 32; i++) {
      const title = "夜色" + i;
      await a("collections", { title, creator: "画室" });
      await a("collections", { title, creator: "目录" + i });
      const c = await b("collections", { title });
      await b("collections/" + c.id + "/shares", { username: login.username });
    }
    const studio = (await a("creators")).items.find((p) => p.name === "画室");
    await page.setViewportSize({ width: 390, height: 520 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    for (const path of [
      "/",
      "/creators",
      "/creators/" + studio.id,
      "/shared",
    ]) {
      await page.goto(s.base + path);
      await expect(
        page.locator(path === "/creators" ? ".directory a" : ".tile").first(),
      ).toBeVisible();
      await move(1150);
      await move(1010);
      await expect(floating).toBeVisible();
      await floating.tap();
      await expect.poll(y).toBe(0);
      await expect(floating).toBeHidden();
    }
    await move(1150);
    await move(980);
    await expect(floating).toBeVisible();
    await page.keyboard.press("Shift+Escape");
    await expect(page.getByText("画廊已隐藏")).toBeVisible();
    await expect(floating).toHaveCount(0);
  } finally {
    await s.close();
  }
});
