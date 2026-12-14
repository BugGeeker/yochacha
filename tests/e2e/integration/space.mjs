import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { client, password, fixture, importFile } from "../support/api.mjs";
import assert from "node:assert/strict";
const src = fixture();
const capacity = Math.ceil((src.length + 96) / 4096) * 4;
const name = "yo-test-space-" + randomUUID();
const docker = (...args) => execFileSync("docker", args, { encoding: "utf8" });
// 只限制一次性容器中的测试对象卷，不消耗宿主盘空间。
docker(
  "run",
  "--name",
  name,
  "--rm",
  "-d",
  "-p",
  "127.0.0.1::4380",
  "--tmpfs",
  "/data:size=8m,uid=10001,gid=10001",
  "--tmpfs",
  "/objects:size=" + capacity + "k,uid=10001,gid=10001",
  "-e",
  "YOCHACHA_LOCAL_SETUP=1",
  "-e",
  "YOCHACHA_SECURE=0",
  "-e",
  "YOCHACHA_MEDIA=/objects",
  "yochacha-check-gallery:latest",
);
try {
  const base = "http://" + docker("port", name, "4380/tcp").trim();
  for (let i = 0; i < 100; i++) {
    await sleep(120);
    if (
      await fetch(base + "/api/health")
        .then((r) => r.ok)
        .catch(() => false)
    )
      break;
  }
  const a = client(base);
  const token = docker("exec", name, "cat", "/data/setup-token").trim();
  const owner = { username: "admin", password: password() };
  await a("setup", { ...owner, token, encrypted: true });
  await a("sessions", owner);
  await a("vault/verify-recovery", await a("vault/setup", owner));

  const asset = await importFile(a, src, "临时.png", "");
  let job;
  for (let n = 0; n < 75; n++) {
    await sleep(200);
    job = (await a("jobs")).items[0];
    if (job.state === "failed") break;
  }
  assert.equal(job.state, "failed");
  const p = "assets/" + asset;
  const all = (await a(p + "/playback")).items;
  assert.equal(all.length, 1);
  assert.equal(all[0].purpose, "original");
  assert((await a(p + "/variants/" + all[0].id)).equals(src));
  const key = password(),
    task = await a("admin/backups", {
      mode: "server",
      password: owner.password,
      backupPassword: key,
    });
  for (let i = 0; i < 150; i++) {
    const state = await a("admin/backups/" + task.taskId);
    if (state.phase === "ready") break;
    assert.notEqual(state.phase, "failed");
    await sleep(100);
  }
  const proof = {
    source: task.taskId,
    password: owner.password,
    backupPassword: key,
    server: true,
  };
  const preview = await a("admin/restores/preview", proof);
  assert(preview.shortfall > 0);
  await a(
    "admin/restores/" + preview.id + "/start",
    {
      ...proof,
      confirm: true,
      admin: owner.username,
      adminPassword: owner.password,
    },
    "POST",
    400,
  );
  assert((await a(p + "/variants/" + all[0].id)).equals(src));
  const target = name + "-split",
    origin = "http://127.0.0.1:4494";
  docker(
    "run",
    "--name",
    target,
    "--rm",
    "-d",
    "-p",
    "127.0.0.1:4494:4380",
    "--tmpfs",
    "/data:size=32m,uid=10001,gid=10001",
    "--tmpfs",
    "/objects:size=16m,uid=10001,gid=10001",
    "-e",
    "YOCHACHA_LOCAL_SETUP=1",
    "-e",
    "YOCHACHA_SECURE=0",
    "-e",
    "YOCHACHA_MEDIA=/objects",
    "yochacha-check-gallery:latest",
  );
  try {
    for (let i = 0; i < 100; i++) {
      await sleep(100);
      if (
        await fetch(origin + "/api/health")
          .then((r) => r.ok)
          .catch(() => false)
      )
        break;
    }
    const file = "/data/backups/" + task.taskId + ".ycb";
    const archive = execFileSync("docker", ["exec", name, "cat", file]);
    execFileSync(
      "docker",
      ["exec", "-i", target, "sh", "-c", "cat > " + file],
      { input: archive },
    );
    const b = client(origin),
      h = {
        "x-setup-token": docker(
          "exec",
          target,
          "cat",
          "/data/setup-token",
        ).trim(),
      };
    const plan = await b(
      "admin/restores/preview",
      { ...proof, password: "" },
      "POST",
      200,
      h,
    );
    assert.equal(plan.shortfall, 0);
    await b(
      "admin/restores/" + plan.id + "/start",
      {
        password: "",
        backupPassword: key,
        confirm: true,
        admin: owner.username,
        adminPassword: owner.password,
      },
      "POST",
      200,
      h,
    );
    for (let i = 0; i < 100; i++) {
      await sleep(100);
      if (!(await b("status")).maintenance) break;
    }
    await b("sessions", owner);
    assert((await b(p + "/variants/" + all[0].id)).equals(src));
    console.log(
      "PASS separate data and media mounts, low space refusal and encrypted restore",
    );
  } finally {
    docker("stop", target);
  }
  console.log(
    "PASS restricted " +
      capacity +
      " KiB volume, no incomplete variant, original readable",
  );
} finally {
  docker("stop", name);
}
