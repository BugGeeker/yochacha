import { afterEach, expect, it, vi } from "vitest";
import { ReadingImages } from "./readingImages";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
it("阅读图首包停滞时取消共用请求，允许重试获取新图", async () => {
  vi.useFakeTimers();
  const request = respond();
  request.mockImplementationOnce(
    (_key: string, init?: RequestInit) =>
      new Promise<Response>((_, reject) => {
        const signal = init!.signal!;
        signal.addEventListener("abort", () => reject(signal.reason));
      }),
  );
  const pool = new ReadingImages();
  pool.preload(["photo"]);
  const pending = pool.acquire("photo");
  const rejected = expect(pending.ready).rejects.toMatchObject({
    name: "AbortError",
  });
  await vi.advanceTimersByTimeAsync(15000);
  await rejected;
  pending.release(true);
  const retry = pool.acquire("photo", "auto", true);
  expect(await retry.ready).toMatch(/^blob:/);
  expect(request).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
  retry.release();
});

it("阅读图只在传输停滞时超时，允许持续接收大图", async () => {
  vi.useFakeTimers();
  let body: ReadableStreamDefaultController<Uint8Array>;
  vi.stubGlobal(
    "fetch",
    async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            body = controller;
          },
        }),
        { headers: { "content-type": "image/jpeg" } },
      ),
  );
  const pool = new ReadingImages();
  for (const stalled of [true, false]) {
    const lease = pool.acquire("image");
    for (let i = 0; i < 3; i++) {
      body!.enqueue(Uint8Array.of(i));
      await vi.advanceTimersByTimeAsync(10000);
    }
    if (stalled) {
      const rejected = expect(lease.ready).rejects.toMatchObject({
        name: "AbortError",
      });
      await vi.advanceTimersByTimeAsync(5000);
      await rejected;
    } else {
      body!.close();
      expect(await lease.ready).toMatch(/^blob:/);
      expect(await lease.blob).toMatchObject({ size: 3, type: "image/jpeg" });
    }
    lease.release(stalled);
    expect(vi.getTimerCount()).toBe(0);
  }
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

it("弱网合并同组请求，单张离开不影响其他缩略图", async () => {
  const request = vi.fn(
    async (_url: string, _options: RequestInit) =>
      new Response(new Uint8Array([0, 0, 0, 1, 65, 0, 0, 0, 2, 66, 67]), {
        headers: { "content-type": "application/octet-stream" },
      }),
  );
  vi.stubGlobal("fetch", request);
  const pool = new ReadingImages();
  const a = pool.acquire("a", "auto", false, { versions: "a,b", index: 0 });
  const b = pool.acquire("b", "auto", false, { versions: "a,b", index: 1 });
  a.release();
  await expect(a.ready).rejects.toMatchObject({ name: "AbortError" });
  expect(await b.ready).toMatch(/^blob:/);
  expect(await (await b.blob).text()).toBe("BC");
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0]![1].signal?.aborted).toBe(false);
  b.release();
  pool.clear();
});

it("批次传输停滞后释放并发槽，仍在阅读的缩略图转为单图下载", async () => {
  vi.useFakeTimers();
  const request = respond();
  const cancel = vi.fn();
  request.mockResolvedValueOnce(
    new Response(new ReadableStream({ cancel }), {
      headers: { "content-type": "application/octet-stream" },
    }),
  );
  const pool = new ReadingImages();
  const group = { versions: "a,b", index: 0 };
  const a = pool.acquire("a", "auto", false, group);
  const b = pool.acquire("b", "auto", false, { ...group, index: 1 });
  const left = expect(a.ready).rejects.toMatchObject({ name: "AbortError" });
  a.release();
  await vi.advanceTimersByTimeAsync(15000);
  expect(cancel).toHaveBeenCalledOnce();
  await left;
  expect(await b.ready).toMatch(/^blob:/);
  expect(request.mock.calls.slice(1).map(([key]) => key)).toEqual(["b"]);
  expect(vi.getTimerCount()).toBe(0);
  b.release();
});

it("滚出视口时取消在途和排队请求，不触发回退", async () => {
  const request = vi.fn(
    (_url: string, options: RequestInit) =>
      new Promise<Response>((_, reject) => {
        options.signal!.addEventListener("abort", () =>
          reject(options.signal!.reason),
        );
      }),
  );
  vi.stubGlobal("fetch", request);
  const pool = new ReadingImages();
  const leases = Array.from({ length: 7 }, (_, i) =>
    pool.acquire(String(i), "auto", false, { versions: i + ",x", index: 0 }),
  );
  const ended = Promise.allSettled(leases.map((l) => l.ready));
  expect(request).toHaveBeenCalledTimes(4);
  leases[6]!.release();
  leases[0]!.release();
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(5));
  pool.clear();
  expect((await ended).every((r) => r.status === "rejected")).toBe(true);
  expect(request).toHaveBeenCalledTimes(5);
  expect(request.mock.calls.every(([, o]) => o.signal?.aborted)).toBe(true);
});

it("批量响应损坏时单图回退，重新加载绕过批次", async () => {
  const request = respond();
  request.mockResolvedValueOnce(
    new Response(new Uint8Array([0, 0, 0, 1, 1]), {
      headers: { "content-type": "application/octet-stream" },
    }),
  );
  const pool = new ReadingImages();
  const group = { versions: "a,b", index: 0 };
  for (const reload of [false, true]) {
    const a = pool.acquire("a", "auto", reload, group);
    expect(await (await a.blob).text()).toBe("a");
    await a.ready;
    a.release(true);
  }
  expect(request).toHaveBeenCalledTimes(3);
});

it("批次不可用时单图回退和解码重试仍受四个并发槽限制", async () => {
  const pending: Array<() => void> = [];
  let peak = 0,
    batches = 0;
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.includes("/assets/thumbnails?")) {
      batches++;
      return new Response(null, { status: 404 });
    }
    await new Promise<void>((resolve) => {
      pending.push(resolve);
      peak = Math.max(peak, pending.length);
    });
    return new Response(url, { headers: { "content-type": "image/webp" } });
  });
  const pool = new ReadingImages();
  const leases = Array.from({ length: 16 }, (_, i) =>
    pool.acquire(String(i), "auto", false, {
      versions: [0, 1, 2, 3].map((n) => String(i - (i % 4) + n)).join(","),
      index: i % 4,
    }),
  );
  await vi.waitFor(() => expect(pending).toHaveLength(4));
  const retry = pool.acquire("retry", "auto", true, {
    versions: "retry,b",
    index: 0,
  });
  expect(batches).toBe(4);
  for (let left = 17; left > 0; left -= 4) {
    await vi.waitFor(() => expect(pending).toHaveLength(Math.min(left, 4)));
    pending.splice(0).forEach((done) => done());
  }
  await Promise.all([...leases, retry].map((l) => l.ready));
  expect(peak).toBe(4);
  pool.clear();
});
