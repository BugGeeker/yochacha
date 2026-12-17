import { it, expect, vi, afterEach } from "vitest";
import { ref } from "vue";
import { discardBatch, uploadPending } from "./queue";
afterEach(() => vi.unstubAllGlobals());
it("重试批次时跳过服务端已确认的连续文件", async () => {
  const batch = { id: "batch", items: ["a", "b"], state: "open" };
  const entries = batch.items.map((name) => ({
    file: new File(["data"], name),
    folder: "",
    kind: "image" as const,
    format: "PNG",
  }));
  const done = ref(0),
    current = ref("");
  const run = () =>
    uploadPending(batch, entries, done, current, new AbortController().signal);
  const paths: string[] = [];
  vi.stubGlobal("fetch", async (path: string) => {
    paths.push(path);
    if (paths.length === 2) throw new TypeError("断开");
    return Response.json({ ok: true });
  });
  await expect(run()).rejects.toThrow("断开");
  expect(done.value).toBe(1);
  await run();
  expect(paths.map((p) => p.split("/").at(-1))).toEqual([
    "a",
    "b",
    "b",
    "commit",
  ]);
});

it("批次已关闭时允许退出，其他取消错误仍然显示", async () => {
  const fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockResolvedValueOnce(
    Response.json({ code: "missing" }, { status: 404 }),
  );
  await expect(discardBatch("closed")).resolves.toBeUndefined();
  for (const status of [403, 404, 500]) {
    fetchMock.mockResolvedValueOnce(new Response(null, { status }));
    await expect(discardBatch("open")).rejects.toMatchObject({ status });
  }
  fetchMock.mockRejectedValueOnce(new TypeError("断开"));
  await expect(discardBatch("open")).rejects.toThrow("断开");
});
