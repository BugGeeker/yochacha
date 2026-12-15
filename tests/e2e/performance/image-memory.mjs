// Linux 发布二进制，临时加密图库。只统计主进程，不包含 FFmpeg。
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import { client, importFile, password, server } from "../support/api.mjs";

function chart(size, codec) {
  return execFileSync(
    "ffmpeg",
    [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=" + size,
      "-frames:v",
      "1",
      "-threads",
      "1",
      "-pix_fmt",
      codec === "png" ? "rgba" : "yuvj420p",
      "-c:v",
      codec,
      "-f",
      "image2pipe",
      "pipe:1",
    ],
    { maxBuffer: 16 << 20 },
  );
}

const jpeg = chart("4096x3072", "mjpeg"),
  png = chart("2800x2000", "png");
const app = await server(
  16439,
  resolve(process.argv[2] ?? "target/release/yochacha"),
);
function measure(phase) {
  const status = readFileSync("/proc/" + app.pid + "/status", "utf8");
  const mib = (key) =>
    Number(status.match(new RegExp(key + ":\\s+(\\d+)"))[1]) / 1024;
  const rss = mib("VmRSS");
  console.log({ phase, rss, peak: mib("VmHWM"), swap: mib("VmSwap") });
  return rss;
}
try {
  const api = client(app.base),
    owner = { username: "test", password: password() };
  measure("boot");
  await api("setup", { ...owner, encrypted: true });
  await api("sessions", owner);
  await api("vault/verify-recovery", await api("vault/setup", owner));
  measure("authenticated");
  for (let round = 1; round <= 2; round++) {
    await importFile(api, jpeg, round + ".jpg", "");
    await importFile(api, png, round + ".png", "");
    const deadline = Date.now() + 180000;
    for (;;) {
      const { items } = await api("jobs");
      assert(!items.some((j) => j.state === "failed"), "image job failed");
      if (items.length && items.every((j) => j.state === "done")) break;
      assert(Date.now() < deadline, "image jobs timed out");
      await sleep(250);
    }
    await sleep(4200);
    const idle = measure("idle-" + round);
    assert(idle < 128, "idle RSS exceeds Linux release budget (128 MiB)");
  }
} finally {
  await app.close();
}
