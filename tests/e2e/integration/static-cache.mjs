import assert from "node:assert/strict";
import { server } from "../support/api.mjs";

const service = await server();
try {
  const get = (path, headers = {}) => fetch(service.base + path, { headers });
  const html = await get("/");
  const modified = html.headers.get("last-modified");
  assert.ok(modified);
  assert.equal(
    html.headers.get("cache-control"),
    "private, max-age=60, must-revalidate",
  );
  const bundles = [
    ...(await html.text()).matchAll(/"(\/assets\/[^"]+\.(?:js|css))"/g),
  ];
  assert.ok(bundles.length >= 2);
  for (const [, file] of bundles) {
    for (const encoding of ["identity", "gzip", "br"]) {
      const response = await get(file, { "accept-encoding": encoding });
      assert.equal(
        response.headers.get("cache-control"),
        "public, max-age=31536000, immutable",
      );
      assert.equal(response.headers.get("vary"), "Accept-Encoding");
      await response.arrayBuffer();
    }
  }
  const validated = await get("/", { "if-modified-since": modified });
  assert.equal(validated.status, 304);
  assert.notEqual(validated.headers.get("cache-control"), "no-store");
  for (const [path, policy] of [
    ["/favicon.svg", "public, max-age=86400"],
    ["/favicon.svg?v=2", "public, max-age=86400"],
    ["/favicon.ico", "public, max-age=86400"],
    ["/apple-touch-icon.png", "public, max-age=86400"],
    ["/settings", "private, max-age=60, must-revalidate"],
    ["/assets/missing-abcdefgh.js", "no-store"],
    ["/api/status", "no-store"],
    ["/media-worker.js", "no-store"],
  ]) {
    const response = await get(path);
    assert.equal(response.headers.get("cache-control"), policy, path);
    await response.arrayBuffer();
  }
  console.log("PASS static cache headers and conditional requests");
} finally {
  await service.close();
}
