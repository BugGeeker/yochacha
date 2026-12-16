import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { textPdf } from "../support/pdf.mjs";

const root = resolve(process.argv[2]);
const data = resolve(root, "share/poppler");
function run(tool, args, input) {
  return execFileSync(resolve(root, "bin", tool), args, {
    env: {
      YOCHACHA_PDF_DATA: data,
      YOCHACHA_PDF_FONTS: resolve(data, "fonts"),
    },
    input,
  });
}
const encodings = run("pdfinfo", ["-listenc"]).toString().split("\n");
for (const name of ["GBK", "Big5", "EUC-JP", "Shift-JIS"])
  assert.ok(encodings.includes(name), "Missing encoding " + name);
const bitmap = run(
  "pdftoppm",
  ["-singlefile", "-gray", "-r", "72", "-"],
  textPdf(),
);
const header = "P5\n120 80\n255\n";
assert.equal(bitmap.subarray(0, header.length).toString(), header);
assert.equal(bitmap.length, header.length + 120 * 80);
assert.ok(
  bitmap.subarray(header.length).some((pixel) => pixel < 64),
  "Blank PDF text",
);
console.log("Poppler encoding tables and Base 14 rendering OK");
