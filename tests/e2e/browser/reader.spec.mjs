import { publishedBatch } from "../support/api.mjs";
import { test, expect } from "@playwright/test";
import { server, client, password, fixture } from "../support/api.mjs";
test("混排作品，滚动释放视频源后点击续播", async ({ page }) => {
  const s = await server(
      (process.env.YO_BROWSER === "webkit"
        ? 20
        : process.env.YO_BROWSER === "firefox"
          ? 10
          : 0) + 4465,
    ),
    a = client(s.base),
    login = { username: "reader", password: password() };
  try {
    await a("setup", { locale: "en-US", ...login, encrypted: false });
    await a("sessions", login);
    const items = Array.from({ length: 50 }, (_, i) => {
      const video = [0, 24, 47, 48, 49].includes(i);
      return {
        group: "new:晨光",
        kind: video ? "video" : "image",
        name: i + (video ? ".mp4" : ".png"),
      };
    });
    const batch = await a("imports", {
        processing: {},
        request: password(),
        items,
      }),
      image = fixture(),
      clip = fixture(true, true);
    for (const [i, id] of batch.items.entries())
      await a(
        "imports/" + batch.id + "/items/" + id,
        items[i].kind === "video" ? clip : image,
        "PUT",
      );
    await a("imports/" + batch.id + "/commit", {});
    await publishedBatch(a, batch);
    const path = "collections/" + (await a("collections")).items[0].id;
    await page.goto(s.base + "/" + path);
    await page.getByLabel("用户名", { exact: true }).fill(login.username);
    await page.getByLabel("密码", { exact: true }).fill(login.password);
    await page.getByRole("button", { name: "登录", exact: true }).click();
    const articles = page.locator(".reader article"),
      v = articles.first().locator("video");
    await expect(articles).toHaveCount(50);
    const checkGaps = async (gap) => {
      const gaps = await articles.evaluateAll((nodes) => {
        const rects = nodes.map((node) => node.getBoundingClientRect());
        return rects.slice(1).map((r, i) => r.top - rects[i].bottom);
      });
      for (const measured of gaps) expect(measured).toBeCloseTo(gap, 1);
    };
    await checkGaps(8);
    const detail = await a(path);
    expect(
      await articles.evaluateAll((ns) => ns.map((n) => n.dataset.reading)),
    ).toEqual(detail.items.map((i) => i.id));
    await expect(v).toBeVisible();
    await expect(v).toHaveJSProperty("paused", true);
    const play = articles.first().locator(".read-play");
    await expect(play).toHaveText("");
    await expect(play).toHaveAccessibleName(
      "播放 " + detail.items[0].title.replace(/\.mp4$/, ""),
    );
    await play.click();
    await expect(play).toHaveAttribute("data-state", "playing");
    await v.evaluate(async (e) => {
      e.muted = true;
      await e.play();
      e.pause();
      e.currentTime = 0.75;
    });
    await expect
      .poll(() => v.evaluate((e) => e.currentTime))
      .toBeGreaterThan(0.5);
    await expect(play).toHaveAttribute("data-state", "paused");
    await expect(play).toHaveText("");
    const pausedVideo = await v.elementHandle();
    const widthPicker = page.getByRole("button", { name: "阅读宽度" });
    await widthPicker.click();
    for (const [name, width] of [
      ["窄幅", 640],
      ["默认", 920],
    ]) {
      await page.getByRole("button", { name, exact: true }).click();
      await expect(v).toHaveJSProperty("clientWidth", width);
      expect(await pausedVideo.evaluate((el) => el.isConnected)).toBe(true);
      await expect(v).toHaveJSProperty("paused", true);
      expect(await v.evaluate((el) => el.currentTime)).toBeCloseTo(0.75, 1);
    }
    await widthPicker.click();
    await articles.last().scrollIntoViewIfNeeded();
    await expect(v).not.toHaveAttribute("src", /.+/);
    await expect(v).toHaveJSProperty("paused", true);
    await articles.first().scrollIntoViewIfNeeded();
    await expect(v).toBeVisible();
    await expect(play).toHaveAccessibleName(
      "继续播放 " + detail.items[0].title.replace(/\.mp4$/, ""),
    );
    await play.click();
    await expect
      .poll(() => v.evaluate((e) => e.currentTime), { timeout: 3200 })
      .toBeGreaterThan(0.5);
    await expect(play).toHaveAttribute("data-state", "ended");
    await expect(play).toHaveAccessibleName(
      "重新播放 " + detail.items[0].title.replace(/\.mp4$/, ""),
    );
    await play.press("Enter");
    await expect(play).toHaveAttribute("data-state", "playing");
    expect(detail.items.slice(0, 5).every((i) => i.kind === "video")).toBe(
      true,
    );
    const original = batch.items;
    await a(
      path + "/order",
      {
        mode: "manual",
        revision: detail.revision,
        assetIds: [original[0], original[0]],
      },
      "PUT",
      400,
    );
    const button = (name) =>
      page.getByRole("button", { name, exact: true }).first();
    await expect(button("排序")).toHaveCount(0);
    await button("编辑").click();
    await expect(page).toHaveURL(s.base + "/" + path + "/edit");
    await expect(page.locator(".sort-item")).toHaveCount(50);
    if (!process.env.YO_BROWSER) {
      await touchSort(page, detail);
      const handles = page.locator(".sort-handle");
      const start = await handles.first().boundingBox(),
        end = await handles.nth(2).boundingBox();
      await page.mouse.move(
        start.x + start.width / 2,
        start.y + start.height / 2,
      );
      await page.mouse.down();
      await page.mouse.move(end.x + end.width * 0.76, end.y + end.height / 2, {
        steps: 18,
      });
      await expect(page.locator(".drag-preview")).toBeVisible();
      await page.mouse.up();
      await expect(page.locator(".sort-item .truncate").first()).toHaveText(
        detail.items[1].title,
      );
      await button("取消").click();
      await button("放弃更改").click();
      await expect(articles).toHaveCount(50);
      await button("编辑").click();
    }
    await page.locator(".pick").first().click();
    await button("下移").press("Enter");
    await button("保存").click();
    await expect(articles).toHaveCount(50);
    const changed = await a(path);
    expect(changed.items[0].id).toBe(detail.items[1].id);
    await a(
      path + "/order",
      { mode: "global", revision: detail.revision },
      "PUT",
      409,
    );
    await a(
      "admin/settings",
      { videoPosition: "last", encrypted: false, hours: 24 },
      "PATCH",
    );
    expect((await a(path)).items).toHaveLength(50);
    expect((await a(path)).items[0].id).toBe(changed.items[0].id);
    const reset = await a(
      path + "/order",
      { mode: "original", revision: changed.revision },
      "PUT",
    );
    expect(reset.items.map((i) => i.id)).toEqual(original);
    const last = await a(
      path + "/order",
      { mode: "global", revision: reset.revision },
      "PUT",
    );
    expect(last.items.slice(-5).every((i) => i.kind === "video")).toBe(true);
    await page.reload();
    await expect(articles).toHaveCount(50);
    await page.setViewportSize({ width: 390, height: 844 });
    await checkGaps(4);
    await articles.last().scrollIntoViewIfNeeded();
    await expect(articles.last().locator("video")).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 800 });
    await button("缩略图").click();
    await expect(page).toHaveURL(/view=grid/);
    const other = await a("collections", { title: "另一组" });
    for (const id of [path, "collections/" + other.id, "media"]) {
      await page.goto(s.base + "/" + id);
      await expect(button("缩略图")).toHaveAttribute("aria-pressed", "true");
    }
    await page.goto(s.base + "/" + path + "#at-" + original[24]);
    await expect(articles).toHaveCount(50);
    await expect(page.locator("#read-" + original[24])).toBeInViewport();
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(page).toHaveURL(s.base + "/" + path);
    await expect(articles).toHaveCount(50);
    await page.goto(s.base + "/media");
    await page.goto(s.base + "/" + path);
    await expect(button("缩略图")).toHaveAttribute("aria-pressed", "true");
    await button("连续阅读").click();
    await expect(articles).toHaveCount(50);
    await page.goto(s.base + "/media");
    await expect(articles).toHaveCount(48);
    await articles.last().scrollIntoViewIfNeeded();
    await expect(articles).toHaveCount(50);
    expect(
      new Set(
        await articles.evaluateAll((ns) => ns.map((n) => n.dataset.reading)),
      ),
    ).toEqual(new Set(original));
  } finally {
    await s.close();
  }
});

// 使用第二个上下文模拟触屏，取消草稿后桌面会话仍能按原版本提交。
async function touchSort(desktop, detail) {
  const context = await desktop
    .context()
    .browser()
    .newContext({
      locale: "zh-CN",
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      reducedMotion: "no-preference",
      storageState: await desktop.context().storageState(),
    });
  try {
    const page = await context.newPage();
    await page.goto(desktop.url().split("/edit")[0]);
    await page.locator(".read-play").first().tap();
    await expect(page.locator(".reader video").first()).toHaveJSProperty(
      "controls",
      true,
    );
    await page.getByRole("button", { name: "编辑", exact: true }).tap();
    const handles = page.locator(".sort-handle");
    await expect(handles).toHaveCount(50);
    const button = page.getByRole("button", { name: "取消", exact: true });
    const motion = () =>
      button.evaluate((el) => getComputedStyle(el).transitionDuration);
    expect(await motion()).toContain("0.12s");
    const cdp = await context.newCDPSession(page);
    await handles
      .first()
      .evaluate((el) => el.scrollIntoView({ block: "center" }));
    const box = await handles.first().boundingBox(),
      target = await handles.nth(1).boundingBox();
    const touch = (type, x, y = box.y + box.height / 2) =>
      cdp.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: x == null ? [] : [{ x, y }],
      });
    const x0 = box.x + box.width / 2;
    // 日常滑动从缩略图上开始也应正常滚动，不能改变顺序。
    const y0 = box.y + box.height / 2;
    await touch("touchStart", x0);
    for (let i = 1; i <= 7; i++) await touch("touchMove", x0, y0 - i * 18);
    await page.waitForTimeout(150);
    await touch("touchEnd");
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(30);
    await expect(page.locator(".drag-preview")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "保存", exact: true }),
    ).toBeDisabled();
    await page.evaluate(() => scrollTo(0, 0));
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
    await touch("touchStart", x0);
    await page.waitForTimeout(310);
    for (let i = 1; i <= 14; i++) {
      await touch(
        "touchMove",
        x0 + ((target.x + target.width * 0.78 - x0) * i) / 14,
      );
      await page.waitForTimeout(18);
    }
    await expect(page.locator(".drag-preview")).toBeVisible();
    await touch("touchEnd");
    await expect(page.locator(".sort-item .truncate").first()).toHaveText(
      detail.items[1].title,
    );
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect.poll(motion).toBe("0s");
    await button.tap();
    await page.getByRole("button", { name: "放弃更改" }).tap();
    await expect(page.locator(".reader article")).toHaveCount(50);
  } finally {
    await context.close();
  }
}
