// Rebuild the Windows icon from the app's SVG with the repository's Chromium.
import { createRequire } from "node:module";
import { readFile, writeFile } from "node:fs/promises";
const { chromium } = createRequire(
  new URL("../../tests/e2e/package.json", import.meta.url),
)("@playwright/test");
const source = await readFile("apps/web/public/favicon.svg", "utf8");
const sizes = [16, 20, 24, 28, 32, 36, 40, 48, 64, 96, 128, 256];
const header = Buffer.alloc(6 + sizes.length * 16);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(sizes.length, 4);
const images = [];
let offset = header.length;
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage();
  for (const [i, size] of sizes.entries()) {
    await page.setContent(
      source.replace(
        'width="128" height="128"',
        `width="${size}" height="${size}"`,
      ),
    );
    const image = await page
      .locator("svg")
      .screenshot({ omitBackground: true });
    const entry = 6 + i * 16;
    header[entry] = header[entry + 1] = size % 256;
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(image.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    images.push(image);
    offset += image.length;
  }
  await writeFile(
    "apps/windows/Yochacha.ico",
    Buffer.concat([header, ...images]),
  );
} finally {
  await browser.close();
}
