import { afterEach, expect, it, vi } from "vitest";
import { playback, type ImageQuality } from "./variants";
import { type Card, type Variant } from "@yochacha/api-client";
const card: Card = {
  id: "asset",
  kind: "image",
  title: "",
  author: null,
  count: 1,
  cover: "asset",
  thumbnail: "thumb",
  width: 4096,
  height: 3072,
  duration: null,
  grant: null,
  tags: [],
};
const original: Variant = {
  id: "a",
  purpose: "original",
  mime: "image/jpeg",
  size: 4 << 20,
};
const reading: Variant = {
  id: "b",
  purpose: "reading",
  mime: "image/webp",
  size: 1 << 20,
};
const display: Variant = {
  id: "c",
  purpose: "display",
  mime: "image/avif",
  size: 2 << 20,
};
afterEach(() => vi.unstubAllGlobals());
async function versions(items: Variant[], mode: ImageQuality) {
  vi.stubGlobal("fetch", async () => Response.json({ items }));
  return (await playback(card, new AbortController().signal, mode)).map(
    (v) => v.purpose,
  );
}
it("原图优先，原件已清理时优先选完整显示版", async () => {
  expect(await versions([reading, original, display], "original")).toEqual([
    "original",
    "display",
  ]);
  expect(await versions([reading, display], "original")).toEqual([
    "display",
    "reading",
  ]);
});
it("优化模式优先完整 AVIF，旧图缺少副本时不预取大 JPEG", async () => {
  expect(await versions([original, reading, display], "optimized")).toEqual([
    "display",
    "reading",
  ]);
  expect(await versions([original, reading], "optimized")).toEqual(["reading"]);
  expect(await versions([original], "optimized")).toEqual(["thumb"]);
});
