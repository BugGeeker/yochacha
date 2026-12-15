import { server, client, fixture, importFile, password } from "../support/api.mjs";
import { setTimeout as sleep } from "node:timers/promises";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
const s = await server(4499, process.env.YO_TEST_START);
try {
  const r = client(s.base);
  const login = { username: "alpha", password: password() };
  await r("setup", { ...login, token: s.token, encrypted: true });
  await r("sessions", login);
  await r("vault/verify-recovery", await r("vault/setup", login));
  const img = await importFile(r, fixture(), "hello.png", "new:series");
  const video = await importFile(
    r,
    fixture(true),
    "hello.mp4",
    "new:series2",
    "video",
  );
  let result;
  for (let n = 0; n < 100; n++) {
    await sleep(500);
    result = await r("jobs");
    if (n % 8 === 0)
      console.log(
        result.items.map((x) => [x.title, x.state, x.progress, x.error]),
      );
    if (result.items.every((x) => ["done", "failed"].includes(x.state))) break;
  }
  console.log(
    result.items.map((x) => [x.title, x.state, x.original, x.total, x.error]),
  );
  for (const id of [img, video]) {
    const path = "assets/" + id;
    const variants = (await r(path + "/playback")).items;
    console.log(variants.map((v) => [v.mime, v.purpose, v.size]));
    for (const v of variants) {
      const buf = await r(path + "/variants/" + v.id);
      assert.equal(buf.length, v.size);
      if (v.purpose === "original") continue;
      const codecs = execFileSync(
        "ffprobe",
        [
          "-v",
          "error",
          "-show_entries",
          "stream=codec_name",
          "-of",
          "csv=p=0",
          "pipe:0",
        ],
        { input: buf },
      ).toString();
      console.log("verified", v.purpose, codecs.trim().split("\n"));
      assert(
        codecs.includes(
          v.purpose === "display"
            ? v.mime === "image/avif"
              ? "av1"
              : "webp"
            : v.purpose,
        ),
      );
    }
    if (id === video)
      assert(
        variants.some((v) => v.purpose === "av1") &&
          variants.some((v) => v.purpose === "h264"),
      );
  }
  assert(result.items.every((x) => x.state === "done"));
} finally {
  await s.close();
}
