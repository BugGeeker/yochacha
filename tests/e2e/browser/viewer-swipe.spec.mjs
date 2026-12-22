import { publishedBatch } from "../support/api.mjs";
import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { server, client, password } from "../support/api.mjs";

test.use({
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: async ({ browserName }, use) => use(browserName !== "firefox"),
  reducedMotion: "no-preference",
});

async function touchDriver(page, browserName) {
  const session =
    browserName === "chromium"
      ? await page.context().newCDPSession(page)
      : null;
  return (type, x, y = 450) => {
    const points = x == null ? [] : Array.isArray(x) ? x : [[x, y]];
    if (session)
      return session.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: points.map(([x, y], id) => ({ x, y, id })),
      });
    // WebKit 和 Firefox 的合成事件只覆盖应用手势逻辑。
    return page.locator(".frame img").evaluate(
      (img, { type, points }) => {
        const event = new Event(type.toLowerCase(), {
          bubbles: true,
          cancelable: true,
        });
        Object.assign(event, {
          touches: points.map(([clientX, clientY]) => ({ clientX, clientY })),
        });
        img.dispatchEvent(event);
      },
      { type, points },
    );
  };
}

test("灯箱跟手预览、松手翻页、边界回弹与缩放互斥", async ({
  page,
  browserName,
}) => {
  const s = await server(
    { chromium: 4447, webkit: 4448, firefox: 4449 }[browserName],
  );
  try {
    const a = client(s.base),
      login = { username: "viewer", password: password() };
    await a("setup", { locale: "en-US", ...login, encrypted: false });
    await a("sessions", login);
    await a("me/skin-tone", { skinTone: "peach" }, "PATCH");
    const image = (size) =>
      execFileSync("ffmpeg", [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=size=" + size,
        "-frames:v",
        "1",
        "-c:v",
        "png",
        "-f",
        "image2pipe",
        "pipe:1",
      ]);
    const batch = await a("imports", {
      processing: {},
      request: password(),
      items: [1, 2, 3].map((i) => ({
        kind: "image",
        name: i + ".png",
        group: "new:习作",
      })),
    });
    const wide = image("400x240");
    for (const [i, id] of batch.items.entries())
      await a(
        "imports/" + batch.id + "/items/" + id,
        i ? wide : image("480x1920"),
        "PUT",
      );
    await a("imports/" + batch.id + "/commit", {});
    await publishedBatch(a, batch);
    const path = "collections/" + (await a("collections")).items[0].id;
    await expect
      .poll(
        async () => (await a(path)).items.filter((c) => c.thumbnail).length,
        { timeout: 40000 },
      )
      .toBe(3);
    const { items } = await a(path);
    const url = (i) => s.base + "/" + path + "?media=" + items[i].id;
    await page.goto(url(1));
    await page.getByLabel("用户名", { exact: true }).fill(login.username);
    await page.getByLabel("密码", { exact: true }).fill(login.password);
    await page.getByRole("button", { name: "登录", exact: true }).click();
    const track = page.locator(".viewer-track");
    const img = page.locator(".frame img");
    const left = async () => (await track.boundingBox()).x;
    const at = async (i) => {
      await expect(page).toHaveURL(url(i));
      await expect(img).toHaveAttribute("alt", items[i].title);
      const visible = page.locator(
        ".frame img:not([data-toned]), .frame .tone-image",
      );
      await expect(visible).toBeVisible();
      await expect(visible).toHaveCSS("opacity", "1");
      await expect
        .poll(() =>
          img.evaluate((source) => {
            if (!source.hasAttribute("data-toned"))
              return !source.classList.contains("pending");
            const layer = source.nextElementSibling;
            if (!layer?.matches(".tone-image")) return false;
            const a = source.getBoundingClientRect(),
              b = layer.getBoundingClientRect();
            return ["x", "y", "width", "height"].every(
              (k) => Math.abs(a[k] - b[k]) < 1,
            );
          }),
        )
        .toBe(true);
      await expect.poll(left).toBe(0);
    };
    await at(1);
    const header = page.locator(".viewer > header");
    await expect(header).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(header).toHaveCSS("border-bottom-width", "0px");
    for (const action of [".prev", ".next"]) {
      const arrow = page.locator(".viewer " + action);
      await expect(arrow).toHaveCSS("backdrop-filter", "none");
      await expect(arrow).toHaveCSS("box-shadow", "none");
    }
    await page
      .locator(".viewer")
      .evaluate((el) =>
        Promise.allSettled(el.getAnimations().map((a) => a.finished)),
      );
    const touch = await touchDriver(page, browserName);
    await touch("touchStart", 240);
    await touch("touchMove", 215, 340);
    await touch("touchEnd");
    await at(1);
    // 某些浏览器在触摸结束后补发没有 pointerType 的 click。
    await img.evaluate((el) =>
      el.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 })),
    );
    expect(await page.locator(".frame.zoom").count()).toBe(0);
    // 换用鼠标时，第一次真实点击仍应生效。
    await img.click();
    await expect(page.locator(".frame.zoom")).toHaveCount(1);
    await img.click();
    await expect(page.locator(".frame.zoom")).toHaveCount(0);
    // 长按后松手、轻点图片外的留白都不退出。
    await img.evaluate((el) => {
      for (const [type, timeStamp] of [
        ["touchstart", 0],
        ["touchend", 800],
      ]) {
        const event = new Event(type, { bubbles: true, cancelable: true });
        Object.defineProperties(event, {
          touches: { value: timeStamp ? [] : [{ clientX: 190, clientY: 450 }] },
          timeStamp: { value: timeStamp },
        });
        el.dispatchEvent(event);
      }
    });
    await page.touchscreen.tap(190, 180);
    await at(1);

    // 模拟较慢的高清请求，翻页后应保留同一张预览，避免黑屏。
    let release;
    const hold = new Promise((resolve) => {
      release = resolve;
    });
    await page.route(
      "**/assets/" + items[2].id + "/playback*",
      async (route) => {
        await hold;
        await route.continue();
      },
      { times: 1 },
    );
    await touch("touchStart", 300);
    await touch("touchMove", 165);
    await expect.poll(left).toBeCloseTo(-135, 0);
    const incoming = page.locator(".viewer-preview").last();
    await expect(incoming).toBeInViewport();
    const preview = await incoming.elementHandle();
    const previewUrl = await incoming.getAttribute("src");
    expect((await incoming.boundingBox()).x).toBeCloseTo(255, 0);
    await expect(page).toHaveURL(url(1));
    await touch("touchEnd");
    expect(
      await track.evaluate((el) =>
        el.getAnimations().some((a) => a.playState === "running"),
      ),
    ).toBe(true);
    await expect(page).toHaveURL(url(2));
    await expect(incoming).toBeInViewport({ ratio: 0.99 });
    expect(await incoming.evaluate((el, old) => el === old, preview)).toBe(
      true,
    );
    await expect(incoming).toHaveAttribute("src", previewUrl);
    await expect(img).toHaveCount(0);
    release();
    await at(2);

    // 末张继续左拖有阻尼，松手后回到原位。
    await touch("touchStart", 300);
    await touch("touchMove", 140);
    expect(await left()).toBeLessThan(0);
    expect(await left()).toBeGreaterThan(-60);
    await touch("touchEnd");
    await at(2);
    await touch("touchStart", 100);
    await touch("touchMove", 145);
    await page.waitForTimeout(120);
    await touch("touchEnd");
    await at(2);
    await touch("touchStart", 100);
    await touch("touchMove", 260);
    await touch("touchCancel");
    await at(2);
    await touch("touchStart", 100);
    await touch("touchMove", 260);
    await touch("touchEnd");
    await at(1);
    // 偏心捏合。横图放大两倍后高度仍小于视口，纵向保持居中。
    const before = await img.boundingBox();
    const bar = await header.boundingBox();
    const viewportScale = () => page.evaluate(() => visualViewport.scale);
    const initialScale = await viewportScale();
    const pinch = async (from, to) => {
      await touch("touchStart", from);
      await touch("touchMove", to);
      await touch("touchEnd");
    };
    const narrow = [
      [100, 454],
      [180, 454],
    ];
    const widePinch = [
      [60, 454],
      [220, 454],
    ];
    await pinch(narrow, widePinch);
    const zoomed = await img.boundingBox();
    expect(zoomed.width).toBeCloseTo(before.width * 2, 0);
    expect(zoomed.x + (140 - before.x) * 2).toBeCloseTo(140, 0);
    expect(zoomed.y + zoomed.height / 2).toBeCloseTo(
      before.y + before.height / 2,
      0,
    );
    expect(await viewportScale()).toBe(initialScale);
    expect(await header.boundingBox()).toEqual(bar);
    await at(1);
    // 放大后横拖到边界，不能翻页或退出。
    await touch("touchStart", 100);
    await touch("touchMove", 260);
    expect(await left()).toBe(0);
    await touch("touchEnd");
    await at(1);
    expect((await img.boundingBox()).x).toBeCloseTo(0, 0);
    await touch("touchStart", 310);
    await touch("touchMove", 50);
    await touch("touchEnd");
    expect((await img.boundingBox()).x).toBeCloseTo(-260, 0);
    await at(1);
    // 合成双指转单指，剩余手指可以继续平移，不能触发翻页或单击。
    await img.evaluate((img) => {
      for (const [type, xs] of [
        ["touchstart", [140]],
        ["touchstart", [140, 220]],
        ["touchend", [140]],
        ["touchmove", [260]],
        ["touchend", []],
      ]) {
        const e = new Event(type, { bubbles: true, cancelable: true });
        Object.assign(e, {
          touches: xs.map((clientX) => ({ clientX, clientY: 450 })),
        });
        img.dispatchEvent(e);
      }
    });
    expect((await img.boundingBox()).x).toBeCloseTo(-140, 0);
    await at(1);
    await pinch(widePinch, narrow);
    expect(await img.boundingBox()).toEqual(before);
    await at(1);
    await page.emulateMedia({ reducedMotion: "reduce" });
    // 同样的 45px，快速轻扫应切页，减少动态效果时跳过松手动画。
    const animations = await track.evaluate((el) => {
      for (const [type, x, timeStamp] of [
        ["touchstart", 100, 0],
        ["touchmove", 145, 32],
        ["touchend", null, 48],
      ]) {
        const event = new Event(type, { bubbles: true, cancelable: true });
        Object.defineProperties(event, {
          touches: { value: x == null ? [] : [{ clientX: x, clientY: 450 }] },
          timeStamp: { value: timeStamp },
        });
        el.dispatchEvent(event);
      }
      return el.getAnimations().length;
    });
    expect(animations).toBe(0);
    await at(0);
    await expect(page.getByRole("button", { name: "上一个" })).toBeDisabled();
    await img.tap();
    await expect(track).toHaveCount(0);
    await page.emulateMedia({ reducedMotion: "no-preference" });

    // 从连续阅读的长图中间打开，不能让阅读页随预览手势滚动。
    const row = page.locator("#read-" + items[0].id);
    const read = row.locator(".read-image");
    await expect(read).toBeVisible();
    await row.evaluate((el) => el.scrollIntoView({ block: "center" }));
    const position = () =>
      row.evaluate((el) => [scrollY, el.getBoundingClientRect().top]);
    const saved = await position();
    expect(saved[0]).toBeGreaterThan(0);
    expect(saved[1]).toBeLessThan(0);
    const open = async () => {
      await page.touchscreen.tap(190, 410);
      await expect(img).toHaveAttribute("alt", items[0].title);
      await expect(img).not.toHaveClass(/pending/);
      expect(await position()).toEqual(saved);
    };
    const closed = async () => {
      await expect(track).toHaveCount(0);
      await expect.poll(position).toEqual(saved);
    };
    await open();
    const fit = await img.boundingBox();
    const viewport = await page.locator(".viewer-viewport").boundingBox();
    expect(fit.height).toBeCloseTo(viewport.height, 0);
    expect(fit.width).toBeCloseTo(fit.height / 4, 0);
    expect(fit.x + fit.width / 2).toBeCloseTo(195, 0);
    const enlarge = () =>
      pinch(
        [
          [195, 320],
          [195, 400],
        ],
        [
          [195, 280],
          [195, 440],
        ],
      );
    await enlarge();
    const tall = await img.boundingBox();
    expect(tall.height).toBeCloseTo(fit.height * 2, 0);
    expect(tall.y + (360 - fit.y) * 2).toBeCloseTo(360, 0);
    await touch("touchStart", 195, 170);
    await touch("touchMove", 195, 760);
    await touch("touchEnd");
    expect((await img.boundingBox()).y).toBeCloseTo(viewport.y, 0);
    expect(await position()).toEqual(saved);
    await img.tap();
    await closed();
    await open();
    expect(await img.boundingBox()).toEqual(fit);
    // 缩放期间翻页按钮仍可用，下一张恢复整图。取消手势不能误退出。
    await enlarge();
    await page.locator(".viewer .next").tap();
    await expect(img).toHaveAttribute("alt", items[1].title);
    await expect(img).not.toHaveClass(/pending/);
    expect(await img.boundingBox()).toEqual(before);
    await touch("touchStart", 170);
    await touch("touchCancel");
    await expect(img).toBeVisible();
    await img.tap();
    await closed();
    await open();
    await touch("touchStart", 290);
    await touch("touchMove", 100);
    await touch("touchEnd");
    await expect(img).toHaveAttribute("alt", items[1].title);
    await expect(img).not.toHaveClass(/pending/);
    expect(await position()).toEqual(saved);
    await page.goBack();
    await closed();

    // 屏幕中心是上一张，点开末张。模拟上方内容高度变化，仍按末张恢复。
    const last = page.locator("#read-" + items[2].id);
    await last.scrollIntoViewIfNeeded();
    const top = () => last.evaluate((el) => el.getBoundingClientRect().top);
    const originalTop = await top();
    expect(originalTop).toBeGreaterThan(422);
    await last.locator(".read-image").tap();
    await expect(img).toHaveAttribute("alt", items[2].title);
    await expect(img).not.toHaveClass(/pending/);
    await last.evaluate((el) => {
      document.documentElement.style.overflowAnchor = "none";
      el.style.marginTop = "54px";
    });
    await img.tap();
    await expect(track).toHaveCount(0);
    await expect.poll(top).toBeCloseTo(originalTop, 0);

    // The reader must still allow native browser zoom outside the dialog.
    if (browserName === "chromium") {
      await touch("touchStart", [
        [155, 410],
        [235, 410],
      ]);
      for (const d of [55, 80, 115, 150])
        await touch("touchMove", [
          [195 - d, 410],
          [195 + d, 410],
        ]);
      await touch("touchEnd");
      await expect.poll(viewportScale).toBeGreaterThan(initialScale);
    }
  } finally {
    await s.close();
  }
});
