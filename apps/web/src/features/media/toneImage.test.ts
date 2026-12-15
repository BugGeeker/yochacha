import { expect, it } from "vitest";
import { animated } from "./toneImage";

it("动图保持原生播放，不用静态画布遮挡", async () => {
  const png = (tag: string) =>
    new Blob([new Uint8Array(12), tag], { type: "image/png" });
  expect(await animated(png("acTL"))).toBe(true);
  expect(await animated(png("IDAT"))).toBe(false);
  const webp = (flags: number) =>
    new Blob(["RIFF1234WEBPVP8X1234", new Uint8Array([flags])], {
      type: "image/webp",
    });
  expect(await animated(webp(2))).toBe(true);
  expect(await animated(webp(0))).toBe(false);
  expect(
    await animated(new Blob(["0000ftypavis"], { type: "image/avif" })),
  ).toBe(true);
  expect(await animated(new Blob([], { type: "image/gif" }))).toBe(true);
  expect(await animated(new Blob([], { type: "image/jpeg" }))).toBe(false);
});
