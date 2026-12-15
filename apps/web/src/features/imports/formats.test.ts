import { expect, it } from "vitest";
import { formatCounts, identify, inspectFiles } from "./formats";

it("检查实际文件头，识别兼容品牌 AVIF，排除伪造的后缀", async () => {
  const avif = Uint8Array.from([
    0,
    0,
    0,
    24,
    ...new TextEncoder().encode("ftypmif1....avifmif1"),
  ]);
  expect(identify(avif)).toBe("AVIF");
  expect(identify(new TextEncoder().encode("RIFF....WEBP"))).toBe("WebP");
  expect(identify(new TextEncoder().encode("x.avif"))).toBeUndefined();
  const file = new File([avif], "renamed.mp4", { type: "video/mp4" });
  const rows = await inspectFiles(
    Array.from({ length: 5000 }, () => ({ file, folder: "" })),
    new AbortController().signal,
  );
  expect(formatCounts(rows, "image")).toBe("AVIF × 5000");
  expect(formatCounts(rows, "video")).toBe("");
});

it("兼容扩展长度的 ftyp，忽略版本号和品牌区外的 AVIF 字样", () => {
  const encode = (s: string) => new TextEncoder().encode(s);
  expect(identify(encode("\0\0\0\x01ftyp\0\0\0\0\0\0\0\x1cmif1....avif"))).toBe(
    "AVIF",
  );
  expect(identify(encode("\0\0\0\x10ftypmif1avifavif"))).toBeUndefined();
  expect(identify(encode("\0\0\0\x10ftypmp42avif"))).toBe("MP4");
  expect(identify(encode("\0\0\0\x01ftyp"))).toBeUndefined();
  expect(identify(encode("\0\0\0\x14ftypxxxx....isom"))).toBe("MP4");
});
