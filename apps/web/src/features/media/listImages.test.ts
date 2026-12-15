import { expect, it } from "vitest";
import { listImageId } from "./listImages";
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
