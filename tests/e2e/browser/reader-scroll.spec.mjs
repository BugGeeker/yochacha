import { publishedBatch } from "../support/api.mjs";
import { test, expect } from "@playwright/test";
import { server, client, password, fixture } from "../support/api.mjs";

test("连续阅读来回滚动时复用视频封面，保留节点并释放离屏视频源", async ({
  page,
  browserName,
}) => {
  const s = await server(
    { chromium: 4417, webkit: 4418, firefox: 4419 }[browserName],
  );
  try {
    const a = client(s.base),
      login = { username: "scroll", password: password() };
    await a("setup", { locale: "en-US", ...login, encrypted: false });
    await a("sessions", login);
    const items = Array.from({ length: 12 }, (_, i) => ({
      group: "new:沿途",
      kind: i ? "image" : "video",
      name: i ? i + ".png" : "沿途.mp4",
    }));
    const batch = await a("imports", {
      processing: {},
      request: password(),
      items,
    });
    const image = fixture(),
      clip = fixture(true, true);
    for (const [i, id] of batch.items.entries())
      await a("imports/" + batch.id + "/items/" + id, i ? image : clip, "PUT");
    await a("imports/" + batch.id + "/commit", {});
    await publishedBatch(a, batch);
    const path = "collections/" + (await a("collections")).items[0].id;
    await expect
      .poll(
        async () => (await a(path)).items.slice(0, 2).every((i) => i.thumbnail),
        {
          timeout: 45000,
        },
      )
      .toBeTruthy();
    const [first, picture] = (await a(path)).items;
    const images = [];
    const requests = [];
    page.on("request", (req) => {
      const url = new URL(req.url());
      if (url.pathname.includes("/assets/" + picture.id + "/"))
        images.push(url.pathname);
      if (!url.pathname.includes("/assets/" + first.id + "/")) return;
      requests.push(
        url.pathname.endsWith("/playback")
          ? "playback"
          : url.pathname.endsWith(first.thumbnail)
            ? "poster"
            : "stream",
      );
    });
    await page.goto(s.base + "/" + path);
    await page.getByLabel("用户名", { exact: true }).fill(login.username);
    await page.getByLabel("密码", { exact: true }).fill(login.password);
    await page.getByRole("button", { name: "登录", exact: true }).click();
    const articles = page.locator(".reader article"),
      top = articles.first(),
      poster = top.locator(".video-poster"),
      video = top.locator("video");
    await expect(poster).toHaveCSS("opacity", "1");
    await poster.evaluate((img) => img.decode());
    await expect(video).toBeVisible();
    const photo = articles.nth(1).locator("img");
    await photo.evaluate((img) => img.decode());
    const initialImages = images.slice();
    expect(initialImages.filter((p) => p.includes("/variants/"))).toHaveLength(
      1,
    );
    const initial = requests.slice();
    const nodes = await Promise.all(
      [video, poster, photo].map((x) => x.elementHandle()),
    );
    const roundTrip = async () => {
      await articles.last().scrollIntoViewIfNeeded();
      await expect(video).toHaveCount(1);
      await expect(video).not.toHaveAttribute("src", /.+/);
      await expect(poster).toHaveCount(1);
      await top.scrollIntoViewIfNeeded();
      await expect(video).toBeVisible();
      await expect(poster).toHaveCSS("opacity", "1");
      await poster.evaluate((img) => img.decode());
      for (const node of nodes)
        expect(await node.evaluate((el) => el.isConnected)).toBe(true);
    };
    await roundTrip();
    await photo.evaluate((img) => img.decode());
    expect(images).toEqual(initialImages);
    expect(requests).toEqual(initial);
    expect(initial.sort()).toEqual(["playback", "poster"]);

    const play = top.locator(".read-play");
    await play.click();
    await expect(play).toHaveAttribute("data-state", "playing");
    await video.evaluate((v) => {
      v.pause();
      v.currentTime = 0.8;
    });
    await expect.poll(() => video.evaluate((v) => v.seeking)).toBe(false);
    await expect(poster).toHaveCSS("opacity", "0");
    const before = requests.slice();
    await roundTrip();
    await expect(play).toHaveAttribute("data-state", "paused");
    expect(requests).toEqual(before);
    await play.click();
    await expect(play).toHaveAttribute("data-state", "playing");
    expect(await video.evaluate((v) => v.currentTime)).toBeGreaterThanOrEqual(
      0.7,
    );

    await top.getByRole("button", { name: "放大预览" }).click();
    await expect(page.locator(".frame video")).toHaveAttribute(
      "poster",
      /^blob:/,
    );
    expect(requests.filter((r) => r === "poster")).toHaveLength(1);
    await page.getByRole("button", { name: "关闭预览" }).click();
    await expect(page.locator(".viewer")).toHaveCount(0);
    // 尚未生成缩略图时也不能靠下载视频来显示封面。
    await page.route("**/api/" + path + "/items*", async (route) => {
      const response = await route.fetch();
      const detail = await response.json();
      detail.items[0].thumbnail = null;
      await route.fulfill({ response, json: detail });
    });
    await page.reload();
    await expect(video).toBeVisible();
    await expect(poster).toHaveCount(0);
    expect(await video.evaluate((v) => v.hasAttribute("src"))).toBe(false);
    const streams = requests.filter((r) => r === "stream").length;
    await articles.last().scrollIntoViewIfNeeded();
    await expect(video).toHaveCount(1);
    await expect(video).not.toHaveAttribute("src", /.+/);
    await top.scrollIntoViewIfNeeded();
    await expect(video).toBeVisible();
    expect(requests.filter((r) => r === "stream")).toHaveLength(streams);
    await play.click();
    await expect(play).toHaveAttribute("data-state", "playing");
  } finally {
    await s.close();
  }
});
