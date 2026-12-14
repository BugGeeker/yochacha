import { expect, it, vi } from "vitest";
import { loadThrough } from "./pagination";

it("旧路由在首批数据返回时已失效，不再向后请求", async () => {
  const read = vi.fn(async () => ({
    items: [],
    tags: [],
    nextCursor: "next",
  }));
  await loadThrough(read, "", 48, undefined, () => false);
  expect(read).toHaveBeenCalledOnce();
});
