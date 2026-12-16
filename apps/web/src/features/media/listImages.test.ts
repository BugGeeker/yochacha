import { expect, it } from "vitest";
import { listImageId, listImageUrl, readingPixels } from "./listImages";
import { type Card } from "@yochacha/api-client";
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
it("列表只读缓存，阅读页使用主文件", () => {
  const photo = { ...card, mainImage: "main" };
  expect(listImageId(photo)).toBe("thumb");
  expect(listImageId(photo, false)).toBe("main");
  expect(listImageId({ ...photo, thumbnail: null })).toBeNull();
  expect(listImageId({ ...photo, kind: "video" }, false)).toBe("thumb");
});

it("阅读按实际像素选图，保留授权，缩略图和高分屏用原版本", () => {
  const photo = { ...card, mainImage: "main" };
  expect(readingPixels(1200, 1)).toBe(1200);
  expect(readingPixels(960.25, 1)).toBe(961);
  expect(listImageUrl(photo, false, readingPixels(1200, 1))).toBe(
    "/api/assets/asset/variants/main",
  );
  expect(listImageUrl(photo, false, readingPixels(920, 1))).toBe(
    "/api/assets/asset/variants/main?reading=960",
  );
  expect(listImageUrl(photo, false, readingPixels(480, 2))).toBe(
    "/api/assets/asset/variants/main?reading=960",
  );
  expect(listImageUrl(photo, false, readingPixels(481, 2))).toBe(
    "/api/assets/asset/variants/main",
  );
  expect(listImageUrl({ ...photo, grant: "g" }, false, 920)).toContain(
    "grant=g&reading=960",
  );
  expect(listImageUrl({ ...photo, width: 1200 }, false, 920)).not.toContain(
    "reading=",
  );
  expect(listImageUrl(photo)).toBe("/api/assets/asset/variants/thumb");
  expect(listImageUrl({ ...photo, kind: "video" }, false, 920)).toBe(
    "/api/assets/asset/variants/thumb",
  );
});
