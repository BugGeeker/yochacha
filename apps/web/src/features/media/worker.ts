import type { ProbeResult } from "./distribution";
import { block, open, verify } from "./mediaCrypto";
import sodium from "libsodium-wrappers";
import {
  mediaTickets,
  probeCdn,
  type MediaRequest,
  type TicketResult,
} from "@yochacha/api-client";
const sw = self as unknown as {
  skipWaiting(): Promise<void>;
  clients: {
    claim(): Promise<void>;
    get(
      id: string,
    ): Promise<{ url: string; postMessage(message: string): void } | undefined>;
  };
  addEventListener(
    type: string,
    callback: (event: {
      request: Request;
      clientId: string;
      data: unknown;
      ports: MessagePort[];
      source: { id: string };
      respondWith(r: Promise<Response>): void;
      waitUntil(p: Promise<unknown>): void;
    }) => void,
  ): void;
};
sw.addEventListener("install", (e) => e.waitUntil(sw.skipWaiting()));
sw.addEventListener("activate", (e) => e.waitUntil(sw.clients.claim()));

// 页面共享的预取预算，仅计入当前 pull 之外的片。
let aheadBytes = 0;
const active = new Map<AbortController, string>();
function interval(range: string | null, size: number) {
  if (!range) return [0, size - 1] as const;
  const m = /^bytes=(\d*)-(\d*)$/.exec(range);
  if (!m || (!m[1] && !m[2])) return;
  const a = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const b = m[1] && m[2] ? Math.min(size - 1, Number(m[2])) : size - 1;
  if (Number.isSafeInteger(a) && Number.isSafeInteger(b) && a <= b)
    return [a, b] as const;
}
type Pending = {
  item: MediaRequest;
  resolve: (r: TicketResult) => void;
  reject: (e: unknown) => void;
  signal: AbortSignal;
};
const queues = new Map<string, Pending[]>();
function ticket(
  client: string,
  account: string,
  item: MediaRequest,
  signal: AbortSignal,
) {
  const id = client + account;
  return new Promise<TicketResult>((resolve, reject) => {
    const batch = queues.get(id) ?? [];
    batch.push({ resolve, reject, item, signal });
    queues.set(id, batch);
    if (batch.length === 16) queues.delete(id);
    if (batch.length === 1)
      setTimeout(async () => {
        if (queues.get(id) === batch) queues.delete(id);
        const fresh = batch.filter((p) => {
          if (!p.signal.aborted) return true;
          p.reject(Error());
          return false;
        });
        if (!fresh.length) return;
        try {
          const items: MediaRequest[] = [];
          const indices = fresh.map(({ item }) => {
            const i = items.findIndex(
              (p) =>
                p.asset === item.asset &&
                p.version === item.version &&
                p.grant === item.grant &&
                p.start === item.start,
            );
            return i < 0 ? items.push(item) - 1 : i;
          });
          const result = await limitTickets(() =>
            mediaTickets(
              { body: { account, items } },
              AbortSignal.timeout(15000),
            ),
          );
          fresh.forEach((p, i) => p.resolve(result.items[indices[i]!]!));
        } catch (e) {
          fresh.forEach((p) => p.reject(e));
        }
      }, 6);
  });
}
function limiter(count: number) {
  const waiting: Array<() => void> = [];
  let free = count;
  return async function limited<T>(f: () => Promise<T>) {
    if (free > 0) free--;
    else {
      if (waiting.length >= 128) throw Error();
      await new Promise<void>((resolve) => waiting.push(resolve));
    }
    try {
      return await f();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else free++;
    }
  };
}
const limited = limiter(4),
  limitTickets = limiter(3);
const external: RequestInit = {
  credentials: "omit",
  redirect: "error",
  referrerPolicy: "no-referrer",
  cache: "no-store",
  mode: "cors",
};
class Integrity extends Error {}
async function read(r: Response, length: number) {
  if (
    r.status !== 200 ||
    !r.body ||
    r.headers.get("content-type") !== "application/octet-stream" ||
    Number(r.headers.get("content-length")) !== length
  ) {
    await r.body?.cancel();
    throw new Integrity();
  }
  const bytes = new Uint8Array(length);
  const reader = r.body.getReader();
  let offset = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value.length > length - offset) {
      await reader.cancel();
      throw new Integrity();
    }
    bytes.set(value, offset);
    offset += value.length;
  }
  if (offset !== length) throw new Integrity();
  return bytes;
}
// 只合并同一标签页、同一授权下的在途密文。最后一个读取者离开时取消网络请求。
type Transfer = {
  controller: AbortController;
  users: number;
  data: Promise<Uint8Array | null>;
};
const transfers = new Map<string, Transfer>();
async function ciphertext(
  scope: string,
  url: string,
  length: number,
  signal: AbortSignal,
  seconds: number,
) {
  const key = scope + "|" + url.split("?")[0];
  let transfer = transfers.get(key);
  if (!transfer) {
    const controller = new AbortController();
    const data = fetch(url, {
      ...external,
      signal: AbortSignal.any([
        controller.signal,
        AbortSignal.timeout(seconds * 1000),
      ]),
    }).then(async (r) => {
      if (r.status !== 200) await r.body?.cancel();
      if (r.status === 403) return null;
      if (r.status >= 500 || r.status === 429) throw Error();
      // 收到成功响应后，流中途截断也按完整性故障处理。
      return read(r, length).catch(() => {
        throw new Integrity();
      });
    });
    transfer = { controller, users: 0, data };
    transfers.set(key, transfer);
  }
  const current = transfer;
  current.users++;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    if (--current.users === 0) {
      transfers.delete(key);
      current.controller.abort();
    }
  };
  signal.addEventListener("abort", release, { once: true });
  try {
    return await current.data;
  } finally {
    signal.removeEventListener("abort", release);
    release();
  }
}
async function deliver(
  req: Request,
  client: string,
  account: string,
  item: MediaRequest,
  local: string,
  settled: () => void,
) {
  const page = await sw.clients.get(client);
  if (
    req.signal.aborted ||
    active.size >= 128 ||
    !page ||
    new URL(page.url).origin !== location.origin
  )
    throw Error();
  const abort = new AbortController(),
    signal = abort.signal;
  active.set(abort, client);
  let key: Uint8Array | undefined;
  const finish = () => {
    abort.abort();
  };
  req.signal.addEventListener("abort", finish, { once: true });
  signal.addEventListener(
    "abort",
    () => {
      req.signal.removeEventListener("abort", finish);
      key?.fill(0);
      active.delete(abort);
      settled();
    },
    { once: true },
  );
  const grant = (start: number) =>
    ticket(client, account, { ...item, start }, signal);
  const direct = (range: string | null, requestSignal: AbortSignal) =>
    fetch(local, {
      method: req.method,
      headers: range ? { Range: range } : {},
      cache: "no-store",
      redirect: "error",
      mode: "same-origin",
      signal: requestSignal,
    });
  try {
    const range = req.method === "HEAD" ? null : req.headers.get("range");
    const first = await grant(0);
    signal.throwIfAborted();
    if (first.direct) {
      finish();
      return direct(range, req.signal);
    }
    if (!first.ticket) throw Error();
    await sodium.ready;
    let t = first.ticket;
    signal.throwIfAborted();
    key = verify(t, item.version);
    let deadline = Date.now() + Math.min(60, t.ttl - 15) * 1000;
    const size = t.size,
      unit = t.blocks * block;
    const bounds = interval(range, size);
    const headers = new Headers({
      "Cache-Control": "no-store",
      "Accept-Ranges": "bytes",
      "Content-Type": t.mime,
      "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "same-origin",
    });
    if (!bounds) {
      finish();
      headers.set("Content-Range", "bytes */" + size);
      return new Response(null, { status: 416, headers });
    }
    const [start, end] = bounds;
    headers.set("Content-Length", String(end - start + 1));
    if (range)
      headers.set("Content-Range", "bytes " + start + "-" + end + "/" + size);
    const init = { status: range ? 206 : 200, headers };
    if (req.method === "HEAD") {
      finish();
      return new Response(null, init);
    }
    const perStream = limiter(t.parallel);
    async function renew(i: number) {
      const next = (await grant(i)).ticket;
      signal.throwIfAborted();
      if (
        !next ||
        next.start !== i ||
        next.mime !== t.mime ||
        next.size !== size ||
        next.key !== t.key ||
        next.blocks !== t.blocks
      )
        throw Error();
      verify(next, item.version).fill(0);
      t = next;
      deadline = Date.now() + Math.min(60, t.ttl - 15) * 1000;
    }
    let pendingRenewal: Promise<void> | undefined;
    async function segment(i: number) {
      const base = i * unit,
        len = Math.min(size - base, unit),
        length = len + 40 * Math.ceil(len / block);
      let bytes: Uint8Array | undefined;
      for (let attempt = 0; attempt < 2; attempt++) {
        signal.throwIfAborted();
        if (Date.now() >= deadline || !t.urls[i - t.start]) {
          pendingRenewal ??= renew(i).finally(() => {
            pendingRenewal = undefined;
          });
          await pendingRenewal;
          if (!t.urls[i - t.start]) await renew(i);
        }
        signal.throwIfAborted();
        const url = t.urls[i - t.start]!;
        try {
          const result = await ciphertext(
            client + "|" + account + "|" + (item.grant ?? ""),
            url,
            length,
            signal,
            t.timeout,
          );
          if (!result) {
            if (attempt) throw new Integrity();
            deadline = 0;
            continue;
          }
          bytes = result;
          break;
        } catch (e) {
          if (e instanceof Integrity) throw e;
          signal.throwIfAborted();
          if (!attempt)
            await new Promise((resolve) => setTimeout(resolve, 250));
        }
      }
      const from = Math.max(0, start - base),
        to = Math.min(len, end - base + 1);
      if (!bytes) {
        signal.throwIfAborted();
        if (!t.fallback) throw Error();
        await renew(i);
        if (!t.fallback) throw Error();
        const response = await direct(
          "bytes=" + (base + from) + "-" + (base + to - 1),
          AbortSignal.any([signal, AbortSignal.timeout(t.timeout * 1000)]),
        );
        if (
          response.status !== 206 ||
          response.headers.get("content-range") !==
            "bytes " + (base + from) + "-" + (base + to - 1) + "/" + size ||
          Number(response.headers.get("content-length")) !== to - from
        )
          throw Error();
        const data = new Uint8Array(await response.arrayBuffer());
        if (data.length !== to - from) throw Error();
        page?.postMessage("media-fallback");
        return data;
      }
      signal.throwIfAborted();
      const output = new Uint8Array(to - from);
      for (let j = 0; j < len; j += block) {
        const pos = j + (j / block) * 40;
        const plain = open(
          bytes.subarray(pos, pos + Math.min(block, len - j) + 40),
          key!,
          item.version,
          (base + j) / block,
        );
        if (j + plain.length > from && j < to)
          output.set(
            plain.subarray(Math.max(0, from - j), to - j),
            Math.max(j - from, 0),
          );
        plain.fill(0);
      }
      return output;
    }
    let index = Math.floor(start / unit);
    const queue: Array<Promise<Uint8Array | null>> = [];
    const windowSize = t.mime.startsWith("video/")
      ? Math.min(t.prefetch, Math.max(1, Math.floor(8 / t.blocks)))
      : 1;
    signal.addEventListener(
      "abort",
      () => {
        aheadBytes -= queue.length * unit;
        for (const pending of queue.splice(0))
          void pending.then((bytes) => bytes?.fill(0));
      },
      { once: true },
    );
    return new Response(
      new ReadableStream(
        {
          async pull(controller) {
            try {
              signal.throwIfAborted();
              const next = () => {
                const n = index++;
                return perStream(() => limited(() => segment(n))).catch(
                  () => null,
                );
              };
              const pending = queue.shift();
              if (pending) aheadBytes -= unit;
              const current = pending ?? next();
              while (
                queue.length < windowSize - 1 &&
                index * unit <= end &&
                aheadBytes + unit <= 24 * block
              ) {
                aheadBytes += unit;
                queue.push(next());
              }
              const data = await current;
              if (!data || signal.aborted) {
                data?.fill(0);
                throw Error();
              }
              controller.enqueue(data);
              if (!queue.length && index * unit > end) {
                controller.close();
                finish();
              }
            } catch {
              finish();
              controller.error(Error("媒体加载或认证失败"));
            }
          },
          cancel: finish,
        },
        { highWaterMark: 0 },
      ),
      init,
    );
  } catch (e) {
    finish();
    throw e;
  }
}
const saves = new Map<
  string,
  { client: string; url: string; name: string; expires: number }
>();
sw.addEventListener("fetch", (e) => {
  const req = e.request,
    url = new URL(req.url);
  if (url.origin !== location.origin || !url.pathname.startsWith("/_media/"))
    return;
  const save = saves.get(url.pathname);
  if (save) {
    saves.delete(url.pathname);
    if (
      save.expires > Date.now() &&
      req.mode === "navigate" &&
      req.method === "GET"
    ) {
      const target = new URL(save.url, location.origin);
      url.pathname = target.pathname;
      url.search = target.search;
    } else {
      e.respondWith(Promise.resolve(Response.error()));
      return;
    }
  }
  const match =
    /^\/_media\/([0-9a-f-]{36})(\/api\/assets\/([0-9a-f-]{36})\/variants\/([0-9a-f-]{36}))$/.exec(
      url.pathname,
    );
  const fail = () =>
    new Response(null, {
      status: 403,
      headers: { "Cache-Control": "no-store" },
    });
  if (
    !match ||
    !(save || e.clientId) ||
    !["GET", "HEAD"].includes(req.method) ||
    (!save && req.mode === "navigate")
  ) {
    e.respondWith(Promise.resolve(fail()));
    return;
  }
  let settled!: () => void;
  e.waitUntil(
    new Promise<void>((resolve) => {
      settled = resolve;
    }),
  );
  e.respondWith(
    deliver(
      req,
      save?.client ?? e.clientId,
      match[1]!,
      {
        asset: match[3]!,
        version: match[4]!,
        grant: url.searchParams.get("grant"),
        start: 0,
      },
      match[2] + url.search,
      settled,
    )
      .then((response) => {
        if (!save || !response.ok) return response;
        const headers = new Headers(response.headers);
        headers.set(
          "Content-Disposition",
          "attachment; filename*=UTF-8''" +
            encodeURIComponent(save.name).replace(
              /[()'*]/g,
              (c) => "%" + c.charCodeAt(0).toString(16),
            ),
        );
        return new Response(response.body, {
          headers,
          status: response.status,
        });
      })
      .catch(() => {
        settled();
        return fail();
      }),
  );
});
async function probe() {
  const p = await probeCdn();
  const get = (url: string) =>
    fetch(url, { ...external, signal: AbortSignal.timeout(10000) });
  const first = await get(p.first);
  const bytes = await read(first, p.plain.length + 40);
  await sodium.ready;
  const plain = open(bytes, sodium.from_base64(p.key), p.version, 0);
  if (
    !sodium.memcmp(
      new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
      new Uint8Array(p.digest),
    ) ||
    !sodium.memcmp(plain, new Uint8Array(p.plain))
  )
    throw Error();
  const image = await createImageBitmap(
    new Blob([plain.slice()], { type: "image/png" }),
  );
  image.close();
  const results: ProbeResult[] = [
    {
      status: "pass",
      message: "通过 · 跨域、密文长度、逐字节比对、解密与 PNG 解码",
    },
  ];
  const second = await get(p.second);
  if (!sodium.memcmp(await read(second, bytes.length), bytes)) throw Error();
  const hit =
    second.headers.get("x-cache") ?? second.headers.get("cf-cache-status");
  results.push(
    hit?.toLowerCase().includes("hit")
      ? { status: "pass", message: "通过 · 第二个签名命中缓存" }
      : {
          status: "warning",
          message: "无法确认 · 请检查缓存规则及暴露的 X-Cache 响应头",
        },
  );
  // 保持 URL 结构有效，实际改变签名字段，避免仅触发参数格式校验。
  const invalid = new URL(p.first);
  for (const name of ["s", "Signature", "auth_key", "sign"]) {
    const value = invalid.searchParams.get(name);
    if (!value) continue;
    const offset =
      name === "auth_key" || name === "sign" ? value.lastIndexOf("-") + 1 : 0;
    invalid.searchParams.set(
      name,
      value.slice(0, offset) +
        (value[offset] === "0" ? "1" : "0") +
        value.slice(offset + 1),
    );
    break;
  }
  for (const [label, url] of [
    ["无签名", p.first.split("?")[0]!],
    ["过期", p.expired],
    ["签名错误", invalid.href],
  ] as const) {
    try {
      const r = await get(url);
      await r.body?.cancel();
      const pass = [401, 403].includes(r.status);
      results.push({
        status: pass ? "pass" : "fail",
        message: pass ? "通过" : "失败，请检查边缘鉴权",
        label,
        http: r.status,
      });
    } catch {
      results.push({
        status: "fail",
        message: "无法确认",
        label,
        hint: "请检查错误响应的 CORS 设置",
      });
    }
  }
  const checks = [
    [new URL(p.first).pathname, "未认证回源", [401, 403]],
    ["/api/status", "主站状态隔离", [403, 404]],
    ["/api/sessions", "登录路由隔离", [403, 404]],
    ["/api/media/tickets", "密钥路由隔离", [403, 404]],
  ] as const;
  results.push(
    ...(await Promise.all(
      checks.map(async ([path, label, expected]): Promise<ProbeResult> => {
        try {
          const r = await get(p.origin + path);
          await r.body?.cancel();
          const pass = expected.some((code) => code === r.status);
          return {
            status: pass ? "pass" : "fail",
            message: pass ? "通过" : "失败，请检查反向代理",
            label,
            http: r.status,
          };
        } catch {
          return {
            status: "warning",
            message: "无法确认",
            label,
            hint: "请从受信网络核对防火墙和响应码",
          };
        }
      }),
    )),
  );
  results.push(
    {
      status: "pass",
      message: "通过 · 已连接许可地址，浏览器请求禁用凭据和重定向",
    },
    {
      status: "warning",
      message:
        "无法确认 · 请在边缘核查实际 Cookie、DNS 记录、证书链和回源白名单",
    },
  );
  return {
    results,
    proof: results.some((r) => r.status === "fail")
      ? undefined
      : Array.from(bytes),
  };
}
sw.addEventListener("message", (e) => {
  if (
    e.data &&
    typeof e.data === "object" &&
    "download" in e.data &&
    typeof e.data.download === "string" &&
    e.data.download.startsWith("/_media/") &&
    "name" in e.data &&
    typeof e.data.name === "string"
  ) {
    for (const [path, s] of saves)
      if (s.expires < Date.now()) saves.delete(path);
    if (saves.size >= 32) return;
    const path = "/_media/save/" + crypto.randomUUID();
    saves.set(path, {
      client: e.source.id,
      url: e.data.download,
      name: e.data.name.slice(0, 180),
      expires: Date.now() + 10000,
    });
    e.ports[0]?.postMessage(path);
  }
  if (e.data === "clear") {
    for (const [path, s] of saves)
      if (s.client === e.source.id) saves.delete(path);
    for (const [c, id] of active) if (id === e.source.id) c.abort();
  }
  if (e.data === "probe")
    e.waitUntil(
      probe()
        .then((r) => e.ports[0]?.postMessage(r))
        .catch(() =>
          e.ports[0]?.postMessage({
            results: [
              {
                status: "fail",
                message:
                  "失败 · 请检查 HTTPS、回源头、CORS、签名、内容长度与 Worker 加载",
              },
            ],
          }),
        ),
    );
});
