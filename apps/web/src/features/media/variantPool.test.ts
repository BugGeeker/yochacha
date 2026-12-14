import { it, expect, vi, afterEach } from "vitest";
import type { Card } from "@yochacha/api-client";
import { VariantPool } from "./variantPool";
afterEach(() => vi.unstubAllGlobals());
const card: Card = {
  id: "a",
  kind: "image",
  grant: null,
  title: "",
  author: null,
  cover: "a",
  thumbnail: null,
  count: 1,
  height: null,
  width: null,
  duration: null,
  tags: [],
};
it("共享进行中的候选查询，只在最后一位读者离开后取消", async () => {
  const pool = new VariantPool(),
    a = new AbortController(),
    b = new AbortController();
  const send = vi.fn(
    async (_path: string, init: RequestInit) =>
      new Promise<Response>((_, reject) =>
        init.signal?.addEventListener("abort", () =>
          reject(init.signal?.reason),
        ),
      ),
  );
  vi.stubGlobal("fetch", send);
  const result = Promise.allSettled([
    pool.load(card, "original", a.signal),
    pool.load(card, "original", b.signal),
  ]);
  expect(send).toHaveBeenCalledOnce();
  const signal = send.mock.calls[0]![1].signal!;
  a.abort();
  expect(signal.aborted).toBe(false);
  b.abort();
  expect(signal.aborted).toBe(true);
  expect((await result).every((r) => r.status === "rejected")).toBe(true);
});
it("快速切换画质时旧请求不会覆盖新版本，授权卡片不复用结果", async () => {
  const pool = new VariantPool(),
    a = new AbortController(),
    b = new AbortController();
  const send = vi.fn(async () =>
    Response.json({
      items: [{ id: "1", purpose: "original", size: 50, mime: "image/png" }],
    }),
  );
  vi.stubGlobal("fetch", send);
  const old = pool.load(card, "optimized", a.signal);
  a.abort();
  expect(await pool.load(card, "original", b.signal)).toHaveLength(1);
  await expect(old).rejects.toMatchObject({ name: "AbortError" });
  await pool.load(card, "original", b.signal);
  expect(send).toHaveBeenCalledTimes(2);
  const shared = { ...card, grant: "g" };
  for (let i = 0; i < 2; i++) await pool.load(shared, "original", b.signal);
  expect(send).toHaveBeenCalledTimes(4);
});
