import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
const web = path.resolve(process.argv[2] || "../apps/web/dist");
const out = "previews/login/";
fs.mkdirSync(out, { recursive: true });
fs.copyFileSync("login-demo/demo.html", out + "demo.html");
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    locale: "zh-CN",
  });
  await page.route("**/*", (route) => {
    const p = new URL(route.request().url()).pathname;
    if (p.startsWith("/api/") || p.includes("health"))
      return route.fulfill({
        json: { status: "ok", setup: false, user: null, siteLocale: "zh-CN" },
      });
    const file = path.join(web, p === "/" ? "index.html" : p);
    if (!file.startsWith(web + "/") || !fs.existsSync(file))
      return route.fulfill({ status: 404, body: "" });
    return route.fulfill({ path: file });
  });
  page.on("pageerror", (e) => console.log(e.message));
  await page.goto("http://127.0.0.1:43215/");
  await page.waitForSelector(".access .art", { timeout: 5000 });
  await page.screenshot({ path: out + "before.png" });
  const [markup, sheet] = await page.evaluate(() => {
    const wrap = document.querySelector("main.access");
    const art = wrap.querySelector("aside.art");
    art.querySelector(".login-album, svg")?.remove();
    wrap.querySelector(".front").setAttribute("inert", "");
    wrap.querySelector("form").removeAttribute("method");
    const html = wrap.outerHTML;
    return [
      html,
      Array.from(document.styleSheets)
        .map((s) => s.href)
        .filter(Boolean),
    ];
  });
  const css = sheet
    .map((u) => fs.readFileSync(path.join(web, new URL(u).pathname), "utf8"))
    .join("\n");
  const icon =
    "data:image/svg+xml;base64," +
    fs.readFileSync(web + "/favicon.svg").toString("base64");
  const panel = fs.readFileSync("login-demo/panel.css", "utf8");
  const template =
    '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>私匣 · 云端相册 · 登录页视觉预览</title><style>' +
    css +
    panel +
    '</style><body><div id="app">' +
    markup
      .replaceAll(/src="[^"]+\.svg[^"]*"/g, 'src="' + icon + '"')
      .replace(
        "<footer>",
        '<picture><source media="(min-width:871px)" srcset="cover.webp"><img alt="" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="></picture><video muted autoplay playsinline loop disablepictureinpicture><source media="(min-width:871px) and (prefers-reduced-motion:no-preference)" src="album.mp4" type="video/mp4"></video><footer>',
      ) +
    "</div></body></html>";
  fs.writeFileSync(out + "index.html", template);
  console.log(sheet, markup.slice(0, 220));
} finally {
  await browser.close();
}
