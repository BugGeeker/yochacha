// 一次性 Linux 容器。仅测试自动生成的三件作品。
import { client, password } from "../support/api.mjs";
import { setup, settled } from "../support/cover-fixture.mjs";
import { execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
const name = "yo-sample-" + password(),
  docker = (...args) =>
    execFileSync("docker", args, { encoding: "utf8" }).trim();
const image = process.argv[2] ?? "yochacha-check-gallery:latest";
const platform = process.argv[3] ?? "linux/arm64";
docker(
  "run",
  "--platform",
  platform,
  "--rm",
  "--name",
  name,
  "--cpus=1",
  "--memory=1g",
  "-d",
  "--tmpfs",
  "/data:uid=10001,gid=10001,size=64m",
  "-p",
  "127.0.0.1::4380",
  "-e",
  "YOCHACHA_LOCAL_SETUP=1",
  "-e",
  "YOCHACHA_SECURE=0",
  image,
);
try {
  const base = "http://" + docker("port", name, "4380/tcp");
  for (let i = 0; i < 150; i++) {
    if (
      await fetch(base + "/api/health")
        .then((r) => r.ok)
        .catch(() => false)
    )
      break;
    await sleep(100);
  }
  const token = docker("exec", name, "cat", "/data/setup-token");
  const a = client(base),
    latency = [];
  let running = true,
    transfers = 0;
  const t = Date.now();
  const work = setup({ token }, a, true).finally(() => {
    running = false;
  });
  while (running) {
    await sleep(350);
    const start = performance.now();
    const ok = await a("gallery").catch(() => null);
    if (ok) latency.push(performance.now() - start);
    transfers = Math.max(
      transfers,
      parseInt(docker("exec", name, "du", "-sk", "/data/transfers")),
    );
  }
  const result = await work;
  await settled(a);
  assert(result.maxGray > 150);
  assert((await a("jobs")).items.every((j) => j.state === "done"));
  assert.equal(
    (await a("collections/" + result.cid)).effectiveCover,
    result.img,
  );
  latency.sort((a, b) => a - b);
  console.log({
    platform,
    ms: Date.now() - t,
    maxGray: result.maxGray,
    galleryRequests: latency.length,
    p95ms: Math.round(latency[Math.floor(0.95 * latency.length)]),
    peakBytes: docker("exec", name, "cat", "/sys/fs/cgroup/memory.peak"),
    transfersKiB: transfers,
    objectsKiB: parseInt(docker("exec", name, "du", "-sk", "/data/objects")),
  });
} finally {
  docker("rm", "-f", name);
}
