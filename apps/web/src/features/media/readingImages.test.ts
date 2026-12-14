import { afterEach, expect, it, vi } from "vitest";
import { ReadingImages } from "./readingImages";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
function respond() {
  const mockFetch = vi.fn(
    async (key: string) =>
      new Response(key, {
        headers: { "content-type": "image/webp" },
      }),
  );
  vi.stubGlobal("fetch", mockFetch);
  return mockFetch;
}
async function visit(pool: ReadingImages, key: string) {
  const lease = pool.acquire(key);
  const url = await lease.ready;
  lease.release();
  return url;
}
it("并发阅读和预览共用下载，最后一个使用者离开时释放 URL", async () => {
  const mockFetch = respond(),
    revoke = vi.spyOn(URL, "revokeObjectURL");
  const pool = new ReadingImages();
  const a = pool.acquire("a"),
    b = pool.acquire("a");
  const url = await a.ready;
  expect(url).toMatch(/^blob:/);
  expect(await b.ready).toBe(url);
  a.release();
  expect(revoke).not.toHaveBeenCalled();
  b.release();
  expect(revoke).toHaveBeenCalledWith(url);
  expect(await visit(pool, "a")).not.toBe(url);
  expect(mockFetch).toHaveBeenCalledTimes(1);
  pool.clear();
  await visit(pool, "a");
  expect(mockFetch).toHaveBeenCalledTimes(2);
});
it("按闲置字节和条数淘汰，保留正在使用的图片", async () => {
  const mockFetch = respond();
  const pool = new ReadingImages(5, 2);
  const active = pool.acquire("active");
  await active.ready;
  for (const key of [
    "aa",
    "b",
    "aa",
    "c",
    "b",
    "ddddd",
    "b",
    "large!",
    "large!",
  ])
    await visit(pool, key);
  expect(mockFetch.mock.calls.map(([k]) => k)).toEqual([
    "active",
    "aa",
    "b",
    "c",
    "b",
    "ddddd",
    "b",
    "large!",
    "large!",
  ]);
  const second = pool.acquire("active");
  expect(await second.ready).toBe(await active.ready);
  active.release();
  second.release();
  pool.clear();
});
it("离屏取消未完成的下载，清空后旧请求不能覆盖新结果", async () => {
  const signals: AbortSignal[] = [];
  vi.stubGlobal("fetch", (_: string, { signal }: RequestInit) => {
    signals.push(signal!);
    return Promise.resolve(
      new Response("a", { headers: { "content-type": "image/png" } }),
    );
  });
  const pool = new ReadingImages();
  const old = pool.acquire("a");
  old.release();
  expect(signals[0]?.aborted).toBe(true);
  const next = pool.acquire("a");
  pool.clear();
  const fresh = pool.acquire("a");
  next.release();
  expect(await old.ready).toBeUndefined();
  expect(await next.ready).toBeUndefined();
  expect(await fresh.ready).toMatch(/^blob:/);
  pool.clear();
});
it("拒绝非图片响应，解码失败的资源可以重新获取", async () => {
  const mockFetch = respond();
  mockFetch.mockResolvedValueOnce(
    new Response("video", { headers: { "content-type": "video/mp4" } }),
  );
  const pool = new ReadingImages();
  const bad = pool.acquire("a");
  await expect(bad.ready).rejects.toThrow();
  bad.release(true);
  const corrupt = pool.acquire("a");
  await corrupt.ready;
  corrupt.release(true);
  await visit(pool, "a");
  expect(mockFetch).toHaveBeenCalledTimes(3);
});
it("首图优先，预加载和挂载共用请求，重复预加载不会重复下载", async () => {
  const requests = respond();
  const pool = new ReadingImages();
  pool.preload(["first", "next"]);
  pool.preload(["first", "next"]);
  expect(requests).toHaveBeenNthCalledWith(
    1,
    "first",
    expect.objectContaining({ priority: "high" }),
  );
  expect(requests).toHaveBeenNthCalledWith(
    2,
    "next",
    expect.objectContaining({ priority: "low" }),
  );
  await visit(pool, "first");
  await visit(pool, "next");
  expect(requests).toHaveBeenCalledTimes(2);
  pool.clear();
});
