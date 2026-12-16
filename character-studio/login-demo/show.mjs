import { chromium } from "playwright";
import { pathToFileURL } from "node:url";
import fs from "node:fs";
const b = await chromium.launch({ channel: "chrome" });
const folder = "previews/login/";
try {
  for (const [width, height, name, motion] of [
    [1440, 900, "preview", "no-preference"],
    [1024, 900, "narrow", "no-preference"],
    [390, 844, "mobile", "no-preference"],
    [1440, 900, "still", "reduce"],
  ]) {
    const page = await b.newPage({
      viewport: { width, height },
      locale: "zh-CN",
      reducedMotion: motion,
    });
    const requests = [];
    page.on("request", (r) => requests.push(r.url().slice(-16)));
    page.on("pageerror", (e) => console.log(e));
    await page.goto(
      process.env.PREVIEW_URL || pathToFileURL(folder + "index.html").href,
    );
    const plays = motion !== "reduce" && width > 870;
    if (plays) {
      await page.waitForFunction(
        () => document.querySelector("video").currentTime > 0.08,
        null,
        { timeout: 5000 },
      );
      await page.evaluate(async () => {
        const v = document.querySelector("video");
        v.pause();
        v.currentTime = 1.48;
        await new Promise((ok) => (v.onseeked = ok));
      });
    }
    const rect = await page.locator(".art").boundingBox();
    console.log(name, rect, requests);
    await page.screenshot({
      path: (name === "preview" ? folder : ".tools/login/") + name + ".png",
    });
    if (name === "preview" && process.env.FULL) {
      for (let i = 0; i < 144; i++) {
        await page.evaluate(async (i) => {
          const v = document.querySelector("video");
          const done = new Promise((ok) => (v.onseeked = ok));
          v.currentTime = (i + 0.15) / 24;
          await done;
        }, i);
        await page.screenshot({
          path: ".tools/login/web" + String(i).padStart(3, "0") + ".png",
        });
      }
    }
    await page.close();
  }
} finally {
  await b.close();
}
