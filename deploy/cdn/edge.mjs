// Node 和 Cloudflare Workers 共用校验器。每次命中缓存前都验证完整路径。
export async function handle(request, env, cache) {
  const url = new URL(request.url),
    path = url.pathname;
  const cors = {
    "Access-Control-Allow-Origin": env.GALLERY,
    "Access-Control-Expose-Headers": "X-Cache, Content-Length",
    "Cache-Control": "no-store, no-transform",
    "X-Content-Type-Options": "nosniff",
  };
  const deny = (status) => new Response(null, { status, headers: cors });
  if (
    !["GET", "HEAD"].includes(request.method) ||
    request.headers.has("range") ||
    !/^\/media\/v1\/[a-f0-9-]{36}\/(1|2|4|8|16)\/[a-f0-9-]{36}\/\d{1,5}\.bin$/.test(
      path,
    )
  )
    return deny(403);
  const m = /^\?e=(\d{10})&n=([0-9a-f]{32})&s=([0-9a-f]{64})$/.exec(url.search);
  const time = Date.now() / 1000;
  if (!m || +m[1] <= time || +m[1] > time + 3660) return deny(403);
  const encoder = new TextEncoder();
  const message = encoder.encode([path, m[1], m[2]].join("\n"));
  const signature = Uint8Array.from(m[3].match(/../g), (x) => parseInt(x, 16));
  let allowed = false;
  for (const secret of [env.SIGNING_KEY, env.PREVIOUS_SIGNING_KEY]) {
    if (!secret || secret.length < 32) continue;
    const key = await crypto.subtle.importKey(
      "raw",
      encoder.encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["verify"],
    );
    if (await crypto.subtle.verify("HMAC", key, signature, message)) {
      allowed = true;
      break;
    }
  }
  if (!allowed || !env.ORIGIN_KEY || !env.ORIGIN || !env.GALLERY)
    return deny(403);
  const header = env.ORIGIN_HEADER || "Yochacha-Origin-Auth";
  if (!/^(?:yochacha-|x-cdn-)[a-z0-9-]+$/i.test(header) || header.length > 64)
    return deny(503);
  const key = url.origin + path;
  try {
    const origin = new URL(env.ORIGIN);
    if (
      origin.origin !== env.ORIGIN ||
      (origin.protocol !== "https:" &&
        !/^http:\/\/127\.0\.0\.1:\d+$/.test(env.ORIGIN))
    )
      return deny(503);
    const max = Number(path.split("/")[4]) * (1048576 + 40);
    const cached = await cache.match(key);
    const pull = async () => {
      const r = await fetch(env.ORIGIN + path, {
        headers: { [header]: env.ORIGIN_KEY, "Accept-Encoding": "identity" },
        redirect: "error",
        signal: AbortSignal.timeout(12000),
        cache: "no-store",
      });
      const ttl = Number(
        /(?:^|,\s*)s-maxage=(\d+)(?:,|$)/.exec(
          r.headers.get("cache-control"),
        )?.[1],
      );
      if (r.status !== 200 || !(ttl >= 1 && ttl <= 31536000)) {
        await r.body?.cancel();
        if (r.status === 200) throw new InvalidObject();
        throw Error();
      }
      const data = await validated(r, max);
      const result = new Response(data, {
        headers: {
          "Cache-Control": "public, max-age=" + ttl + ", no-transform",
          "Content-Type": "application/octet-stream",
          "Content-Length": String(data.length),
        },
      });
      await cache.put(key, result);
      return data;
    };
    const data = cached
      ? await validated(cached, max)
      : await (cache.coalesce ? cache.coalesce(key, pull) : pull());
    return new Response(request.method === "HEAD" ? null : data, {
      headers: {
        ...cors,
        "X-Cache": cached ? "HIT" : "MISS",
        "Content-Type": "application/octet-stream",
        "Content-Length": String(data.length),
      },
    });
  } catch (e) {
    return deny(e instanceof InvalidObject ? 422 : 502);
  }
}
// 命中和回源使用同一约束。只复制验证过的字节，不透传缓存响应头。
class InvalidObject extends Error {}
async function validated(r, max) {
  try {
    return await readObject(r, max);
  } catch {
    throw new InvalidObject();
  }
}
async function readObject(r, max) {
  const h = r.headers,
    length = Number(h.get("content-length"));
  if (
    !r.body ||
    r.status !== 200 ||
    h.get("content-type") !== "application/octet-stream" ||
    h.has("content-encoding") ||
    h.has("set-cookie") ||
    h.has("content-range") ||
    !Number.isSafeInteger(length) ||
    length <= 40 ||
    length > max
  ) {
    await r.body?.cancel();
    throw Error();
  }
  const data = new Uint8Array(length),
    reader = r.body.getReader();
  let pos = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value.length > length - pos) {
      await reader.cancel();
      throw Error();
    }
    data.set(value, pos);
    pos += value.length;
  }
  if (pos !== length) throw Error();
  return data;
}
export default {
  fetch(request, env) {
    return handle(request, env, caches.default);
  },
};
