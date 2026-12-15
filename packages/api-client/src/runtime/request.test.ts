import { vi, afterEach, expect, it } from "vitest";
import { getCollectionPage, editCollection, health, onExpired } from "../index";
afterEach(() => vi.unstubAllGlobals());
it("区分封面省略、自动和手选，保留授权范围与取消信号", async () => {
  const send = vi.fn(async (_path: string, _init: RequestInit) =>
    Response.json({ ok: true }),
  );
  vi.stubGlobal("fetch", send);
  const { signal } = new AbortController();
  await getCollectionPage({ id: "a/b", query: { grant: "g+" } }, signal);
  expect(send.mock.calls[0]).toEqual([
    "/api/collections/a%2Fb/items?grant=g%2B",
    expect.objectContaining({
      signal,
      cache: "no-store",
      credentials: "same-origin",
    }),
  ]);
  for (const cover of [undefined, null, "asset"]) {
    const body = { title: "样本", cover, revision: 1 };
    await editCollection({ id: "a", body });
    expect(send.mock.lastCall?.[1]).toMatchObject({
      method: "PATCH",
      headers: { "x-yochacha": "1" },
      body: JSON.stringify(body),
    });
  }
});
it("保留冲突标识，提取失败不回显响应内容", async () => {
  const expire = vi.fn();
  const stop = onExpired(expire);
  vi.stubGlobal("fetch", async () =>
    Response.json(
      { message: "更新冲突", code: "conflict", requestId: "r" },
      { status: 409 },
    ),
  );
  await expect(health()).rejects.toMatchObject({
    status: 409,
    code: "conflict",
    requestId: "r",
  });
  vi.stubGlobal("fetch", async () => new Response("private", { status: 401 }));
  await expect(health()).rejects.toThrow("The request could not be completed.");
  expect(expire).toHaveBeenCalledOnce();
  stop();
});
it("登录拒绝不会误触发已有会话的过期处理", async () => {
  const { login } = await import("../index");
  const expire = vi.fn();
  const stop = onExpired(expire);
  vi.stubGlobal("fetch", async () => new Response(null, { status: 401 }));
  await expect(
    login({
      body: {
        username: "a",
        password: "b",
        proof: {
          challenge: {
            salt: "s",
            target: "t",
            limit: 1,
            tick: 0,
            expires: 1,
            signature: "test",
          },
          number: 0,
        },
      },
    }),
  ).rejects.toMatchObject({ status: 401 });
  expect(expire).not.toHaveBeenCalled();
  stop();
});
it("空库授权与分块摘要只跟随指定请求，末块保持原长度", async () => {
  const { uploadChunk, listBackups } = await import("../index");
  const send = vi.fn(async (_path: string, _init: RequestInit) =>
    Response.json({ ok: true }),
  );
  vi.stubGlobal("fetch", send);
  const body = new Blob(["end"]);
  await uploadChunk({
    id: "test",
    idx: 3,
    body,
    setupToken: "test-only",
    sha256: "f".repeat(64),
  });
  const [path, init] = send.mock.calls[0]!;
  expect(path).toBe("/api/admin/backup-uploads/test/chunks/3");
  expect(init.body).toBe(body);
  expect(new Headers(init.headers).get("x-chunk-sha256")).toBe("f".repeat(64));
  expect(new Headers(init.headers).get("x-setup-token")).toBe("test-only");
  await listBackups({});
  const headers = new Headers(send.mock.calls[1]![1].headers);
  expect(headers.has("x-setup-token")).toBe(false);
  expect(headers.has("x-chunk-sha256")).toBe(false);
});
it.each([
  ["zh-CN", "请求未完成"],
  ["zh-Hant-HK", "請求未完成"],
  ["ja-JP", "リクエストが完了しませんでした。"],
  ["ko-KR", "요청을 완료하지 못했습니다."],
  ["en-US", "The request could not be completed."],
])(
  "uses the request language for empty and non-JSON errors (%s)",
  async (lang, message) => {
    vi.stubGlobal("document", { documentElement: { lang } });
    for (const response of [
      new Response("proxy diagnostic", { status: 502 }),
      Response.json({ message: "  " }, { status: 400 }),
    ]) {
      const send = vi.fn(async (_path: string, _init: RequestInit) => response);
      vi.stubGlobal("fetch", send);
      await expect(health()).rejects.toMatchObject({ message });
      expect(
        new Headers(send.mock.calls[0]![1].headers).get("accept-language"),
      ).toBe(lang);
    }
  },
);
