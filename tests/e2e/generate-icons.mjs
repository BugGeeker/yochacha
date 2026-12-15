// Run node tests/e2e/generate-icons.mjs after changing the master SVG.
import { readFile, writeFile } from "node:fs/promises";
import { chromium } from "@playwright/test";

const root = new URL("../../", import.meta.url);
const web = new URL("apps/web/public/", root);
const svg = await readFile(new URL("favicon.svg", web), "utf8");

// ICO directory entries point to complete PNG frames.
function ico(frames) {
  const header = Buffer.alloc(6 + 16 * frames.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(frames.length, 4);
  let offset = header.length;
  for (const [i, { size, png }] of frames.entries()) {
    const entry = 6 + i * 16;
    header[entry] = header[entry + 1] = size;
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(png.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += png.length;
  }
  return Buffer.concat([header, ...frames.map(({ png }) => png)]);
}

const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage();
  await page.setContent(
    `<style>body{margin:0}svg{display:block;width:100%;height:100%}</style>${svg}`,
  );
  async function render(size) {
    await page.setViewportSize({ width: size, height: size });
    return page.screenshot({ omitBackground: true });
  }
  const frames = [];
  for (const size of [16, 32, 48])
    frames.push({ size, png: await render(size) });
  await writeFile(new URL("favicon.ico", web), ico(frames));
  await writeFile(new URL("deploy/fpk/ICON.PNG", root), await render(64));
  await writeFile(new URL("deploy/fpk/ICON_256.PNG", root), await render(256));
  // iOS applies its own rounded mask to an opaque square.
  await page
    .locator("svg > rect")
    .evaluate((tile) => tile.removeAttribute("rx"));
  await writeFile(new URL("apple-touch-icon.png", web), await render(180));
} finally {
  await browser.close();
}
