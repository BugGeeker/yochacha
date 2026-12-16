import { it, expect, vi, afterEach } from "vitest";
import { shallowRef } from "vue";
import type { Collection } from "@yochacha/api-client";
import { persist } from "./persist";
import { fields } from "./draft";
afterEach(() => vi.unstubAllGlobals());
it("移出手选封面之后冲突，保留已确认版本和剩余草稿", async () => {
  const initial: Collection = {
    id: "x",
    revision: 3,
    cover: "a",
    title: "原名",
    orderMode: "global",
    author: null,
    creators: [],
    items: [],
    tags: [],
  };
  const detail = shallowRef(initial);
  const draft = {
    ...fields(initial),
    title: "修改",
    cover: null,
    pendingTag: "海岸",
  };
  const send = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({ message: "版本冲突" }, { status: 409 }),
  );
  send.mockResolvedValueOnce(Response.json({ ok: true, revision: 4 }));
  vi.stubGlobal("fetch", send);
  await expect(
    persist(detail, draft, ["海岸"], [], {
      removed: true,
      info: true,
      order: true,
      tags: true,
    }),
  ).rejects.toMatchObject({ status: 409 });
  expect(send).toHaveBeenCalledTimes(2);
  expect(JSON.parse(String(send.mock.calls[1]?.[1].body))).toMatchObject({
    revision: 4,
    cover: null,
  });
  expect(detail.value).toMatchObject({
    cover: null,
    revision: 4,
    title: "原名",
  });
  expect(draft.pendingTag).toBe("海岸");
});
