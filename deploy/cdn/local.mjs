import { pipeline } from "node:stream/promises";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { handle } from "./edge.mjs";
export function edge(env) {
  const entries = new Map();
  let total = 0,
    inflight = 0;
  function remove(key) {
    const old = entries.get(key);
    if (old) total -= old.data.length;
    entries.delete(key);
  }
  const pending = new Map();
  const cache = {
    coalesce(key, pull) {
      if (!pending.has(key))
        pending.set(
          key,
          pull().finally(() => pending.delete(key)),
        );
      return pending.get(key);
    },
    match(key) {
      const e = entries.get(key);
      if (!e || e.until < Date.now()) {
        remove(key);
        return;
      }
      entries.delete(key);
      entries.set(key, e);
      return new Response(e.data, { headers: e.headers });
    },
    async put(key, r) {
      const data = new Uint8Array(await r.arrayBuffer());
      remove(key);
      const ttl = Number(
        /max-age=(\d+)/.exec(r.headers.get("cache-control"))[1],
      );
      entries.set(key, {
        data,
        headers: r.headers,
        until: Date.now() + ttl * 1000,
      });
      total += data.length;
      while (entries.size > 8192 || total > 128 * 1048576)
        remove(entries.keys().next().value);
    },
  };
  const server = createServer(async (req, res) => {
    if (
      !req.url.startsWith("/media/v1/") ||
      !["GET", "HEAD"].includes(req.method)
    ) {
      res.writeHead(403, { "cache-control": "no-store" });
      res.end();
      return;
    }
    if (inflight >= 8) {
      res.writeHead(503, {
        "access-control-allow-origin": env.GALLERY || "null",
        "cache-control": "no-store",
      });
      res.end();
      return;
    }
    inflight++;
    res.setTimeout(30000, () => res.destroy());
    try {
      const r = await handle(
        new Request("http://edge.local" + req.url, {
          method: req.method,
          headers: req.headers,
        }),
        env,
        cache,
      );
      res.writeHead(r.status, Object.fromEntries(r.headers));
      if (r.body) await pipeline(r.body, res);
      else res.end();
    } catch {
      if (!res.headersSent) res.writeHead(502, { "cache-control": "no-store" });
      res.end();
    } finally {
      inflight--;
    }
  });
  server.maxConnections = 128;
  return {
    server,
    entries,
    clear() {
      entries.clear();
      total = 0;
    },
  };
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { server } = edge(process.env);
  server.listen(Number(process.env.PORT || 4382), "127.0.0.1");
}
