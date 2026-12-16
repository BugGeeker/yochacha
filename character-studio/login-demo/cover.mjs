import { chromium } from "playwright";
import { readFileSync, writeFileSync } from "node:fs";
const b = await chromium.launch({ channel: "chrome" });
try {
  const page = await b.newPage();
  const data = await page.evaluate(
    async (url) => {
      const i = new Image();
      i.src = url;
      await i.decode();
      const canvas = document.createElement("canvas");
      canvas.width = i.width;
      canvas.height = i.height;
      canvas.getContext("2d").drawImage(i, 0, 0);
      return canvas.toDataURL("image/webp", 0.9);
    },
    "data:image/png;base64," +
      readFileSync(".tools/login/f000.png").toString("base64"),
  );
  writeFileSync(
    "previews/login/cover.webp",
    Buffer.from(data.split(",")[1], "base64"),
  );
} finally {
  await b.close();
}
