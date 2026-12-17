import { publishedBatch } from "../support/api.mjs";
import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { server, client, password } from "../support/api.mjs";

test.use({
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  reducedMotion: "no-preference",
});

async function touchDriver(page, browserName) {
  if (browserName === "chromium") {
    const session = await page.context().newCDPSession(page);
    return (type, x, y = 450) =>
      session.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: x == null ? [] : [{ x, y }],
      });
  }
  // 其他引擎没有 CDP 手势入口，使用相同坐标派发触摸事件。
  return (type, x, y = 450) =>
    page.locator(".frame").evaluate(
      (frame, { type, x, y }) => {
        const event = new Event(type.toLowerCase(), {
          bubbles: true,
          cancelable: true,
        });
        Object.assign(event, {
          touches: x == null ? [] : [{ clientX: x, clientY: y }],
        });
        frame.dispatchEvent(event);
      },
      { type, x, y },
    );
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
    const image = execFileSync("ffmpeg", [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=400x240",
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
    for (const id of batch.items)
      await a("imports/" + batch.id + "/items/" + id, image, "PUT");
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
    await img.tap();
    await expect(page.locator(".frame.zoom")).toBeVisible();
    await touch("touchStart", 100);
    await touch("touchMove", 260);
    expect(await left()).toBe(0);
    await touch("touchEnd");
    await at(1);
    await img.tap();
    await expect(page.locator(".frame.zoom")).toHaveCount(0);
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
  } finally {
    await s.close();
  }
});
