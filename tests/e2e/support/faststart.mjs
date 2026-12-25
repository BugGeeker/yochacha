import assert from "node:assert/strict";
import { client, fixture, importFile, password, published } from "./api.mjs";

// Only use with an empty, disposable test library.
export async function checkVideoLayout(base, encrypted) {
  const r = client(base);
  const login = { username: "layout", password: password() };
  await r("setup", { locale: "en-US", ...login, encrypted });
  await r("sessions", login);
  if (encrypted)
    await r("vault/verify-recovery", await r("vault/setup", login));
  for (const format of ["av1", "h264"]) {
    const input = fixture(true, format === "h264");
    const id = await importFile(r, input, "sample.mp4", "", "video", {
      video: { format, quality: "balanced" },
    });
    const job = await published(r, id);
    assert.equal(job.notice, null, JSON.stringify(job));
    assert.equal(job.outcome, format === "av1" ? "transcoded" : "reencoded");
    const track = await r("assets/" + id + "/playback");
    const url = "assets/" + id + "/variants/" + track.id;
    const bytes = await r(url);
    assert.equal(bytes.length, track.size);
    const boxes = [];
    for (let i = 0; i < bytes.length;) {
      const size = bytes.readUInt32BE(i);
      assert(size >= 8 && i + size <= bytes.length);
      boxes.push(bytes.toString("ascii", i + 4, i + 8));
      i += size;
    }
    assert.equal(boxes[0], "ftyp");
    assert(boxes.indexOf("moov") > 0);
    assert(boxes.indexOf("moov") < boxes.indexOf("mdat"));
    assert.equal(boxes.includes("moof"), encrypted);
    const slice = await r(url, undefined, "GET", 206, { range: "bytes=9-123" });
    assert.deepEqual(slice, bytes.subarray(9, 124));
    console.log("PASS", format, { encrypted, boxes, size: bytes.length });
  }
}
