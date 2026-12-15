import assert from "node:assert/strict";
import { loginBody, client, password, server } from "../support/api.mjs";

const s = await server(4481);
try {
  const request = client(s.base);
  const login = { username: "subscriber", password: password() };
  await request("setup", { locale: "en-US", ...login, encrypted: false });
  await request("sessions", login);
  const other = await fetch(s.base + "/api/sessions", {
    method: "POST",
    headers: { "content-type": "application/json", "x-yochacha": "1" },
    body: JSON.stringify(await loginBody(s.base, login)),
  });
  assert.equal(other.status, 200);
  await other.body.cancel();
  const cookie = other.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie);
  const stream = await fetch(s.base + "/api/events", {
    headers: { cookie },
    signal: AbortSignal.timeout(15000),
  });
  assert.equal(stream.status, 200);
  assert.match(stream.headers.get("content-type"), /^text\/event-stream/);
  assert.equal(stream.headers.get("cache-control"), "no-store");
  let pending = "",
    snapshot = false,
    locked = false;
  for await (const chunk of stream.body.pipeThrough(new TextDecoderStream())) {
    pending += chunk;
    const messages = pending.split(/\r?\n\r?\n/);
    pending = messages.pop();
    for (const message of messages) {
      assert.equal(locked, false);
      if (message.startsWith("event: jobs")) {
        const data = message.match(/^data: (.+)$/m);
        assert.ok(data);
        assert.deepEqual(JSON.parse(data[1]), [[0, 0], 0]);
        if (!snapshot) {
          snapshot = true;
          await request("vault/lock", {});
        }
      } else {
        assert.match(message, /^event: locked\r?\ndata: locked$/);
        locked = true;
      }
    }
  }
  assert.ok(snapshot && locked && !pending);
  console.log("PASS SSE snapshot, cross-session lock and stream closure");
} finally {
  await s.close();
}
