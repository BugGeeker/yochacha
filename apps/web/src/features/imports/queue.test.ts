import { it, expect, vi, afterEach } from "vitest";
import { ref } from "vue";
import { uploadPending } from "./queue";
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
