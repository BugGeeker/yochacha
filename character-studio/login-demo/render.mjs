import { build } from "vite";
import { chromium } from "playwright";
import path from "node:path";
import fs from "node:fs";
const work = ".tools/login/",
  js = (
    await build({
      configFile: false,
      publicDir: false,
      logLevel: "error",
      build: {
        write: false,
        rollupOptions: { input: path.resolve("login-demo/scene.js") },
      },
    })
  ).output[0].code;
const browser = await chromium.launch({ channel: "chrome" });
try {
  const p = await browser.newPage();
  p.on("console", (msg) => console.log(msg.text().slice(0, 180)));
  p.on("pageerror", (e) => console.error(e));
  const N = Number(process.env.SIZE || 1080);
  await p.route("**/*", (r) => {
    const url = new URL(r.request().url());
    if (url.pathname === "/")
      return r.fulfill({
        contentType: "text/html",
        body: '<script type="module" src="/scene.js"></script>',
      });
    if (url.pathname === "/scene.js")
      return r.fulfill({ contentType: "text/javascript", body: js });
    if (url.pathname.startsWith("/models/"))
      return r.fulfill({ path: "public" + url.pathname });
    return r.fulfill({ status: 404, body: "" });
  });
  await p.goto("http://127.0.0.1:42772/?size=" + N);
  await p.waitForFunction(() => window.drawFrame !== undefined, undefined, {
    timeout: 12000,
  });
  const frames =
    process.argv[2] === "all"
      ? Array.from({ length: 144 }, (_, i) => i)
      : process.argv.slice(2).map(Number);
  for (const f of frames) {
    const data = await p.evaluate((i) => window.drawFrame(i), f);
    fs.writeFileSync(
      work + "f" + String(f).padStart(3, "0") + ".png",
      Buffer.from(data.split(",")[1], "base64"),
    );
    if (f % 12 === 0 || frames.length < 10) console.log(f);
  }
} finally {
  await browser.close();
}
