// Exercise an actual in-flight upload and the resulting AV1 job on a disposable server.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { published } from "../../tests/e2e/support/api.mjs";

export async function videoWithStopChecks(a, check) {
  const source = execFileSync(
    "ffmpeg",
    [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=1280x720:duration=6:rate=24",
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "17",
      "-movflags",
      "frag_keyframe+empty_moov",
      "-f",
      "mp4",
      "pipe:1",
    ],
    { maxBuffer: 32 * 1024 * 1024, windowsHide: true },
  );
  const batch = await a("imports", {
    request: randomUUID(),
    items: [{ name: "tasks.mp4", group: "", kind: "video" }],
    processing: { video: { format: "av1", resolution: 720, quality: "high" } },
  });
  const id = batch.items[0];
  const path = "imports/" + batch.id;
  let stream;
  const body = new ReadableStream({
    start(controller) {
      stream = controller;
      controller.enqueue(source.subarray(0, source.length / 2));
    },
  });
  // Leave the PUT open until the stop request has been cancelled.
  const upload = a(path + "/items/" + id, body, "PUT");
  try {
    await Promise.race([
      sleep(350),
      upload.then(() => assert.fail("Upload ended prematurely")),
    ]);
    await check("upload");
  } finally {
    stream.enqueue(source.subarray(source.length / 2));
    stream.close();
    await upload;
  }
  await a(path + "/commit", {});
  for (let i = 0; i < 300; i++) {
    const { items } = await a("jobs?batch=" + batch.id + "&limit=1");
    const job = items.find((item) => item.id === id);
    if (!job || job.state === "failed")
      throw Error("Missed running video job: " + JSON.stringify(job));
    if (job.state === "running") {
      await check("AV1 job");
      const done = await published(a, id);
      assert.equal(done.attempt, 1);
      return id;
    }
    await sleep(30);
  }
  throw Error("Video job did not start");
}
