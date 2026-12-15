import { setTimeout as sleep } from "node:timers/promises";
import { verifyTls } from "./cdn-tls.mjs";
// 使用只属于本次测试的项目名、命名卷和合成图片。禁止继承本机的 .env。
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { client, fixture, importFile, password } from "../support/api.mjs";
const project = "yo-cdn-" + randomUUID(),
  dir = await mkdtemp(join(tmpdir(), "yo-distribution-"));
const file = join(dir, "deploy.key");
const base = "http://127.0.0.1:14580",
  origin = "http://127.0.0.1:14581";
await writeFile(file, randomBytes(32).toString("base64url"), { mode: 0o444 });
function compose(withOrigin, ...args) {
  return execFileSync(
    "docker",
    [
      "compose",
      "--env-file",
      ".env.example",
      "-p",
      project,
      "-f",
      "compose.yaml",
      ...(withOrigin ? ["-f", "compose.cdn.yaml"] : []),
      ...args,
    ],
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
      env: {
        ...process.env,
        YOCHACHA_PORT: "14580",
        YOCHACHA_SECURE: "1",
        YOCHACHA_CDN_ORIGIN_PORT: "14581",
        YOCHACHA_CDN_SECRET_FILE: file,
        YOCHACHA_CDN_SITES:
          "https://cdn.example.com,https://origin.example.com",
      },
    },
  );
}
try {
  compose(true, "build");
  compose(false, "up", "-d", "--wait", "--no-build");
  const a = client(base);
  const token = compose(
    false,
    "exec",
    "-T",
    "gallery",
    "cat",
    "/data/setup-token",
  ).trim();
  const owner = { username: "owner", password: password() };
  await a("setup", { ...owner, token, encrypted: true });
  await a("sessions", owner);
  await a("vault/verify-recovery", await a("vault/setup", owner));
  assert((await a("admin/cdn")).managed);
  const image = fixture(),
    asset = await importFile(a, image, "legacy.png", "");
  compose(true, "up", "-d", "--wait", "--no-build");
  compose(
    true,
    "exec",
    "-T",
    "origin",
    "sh",
    "-ec",
    "test -S /ipc/publish && test ! -e /data/setup-token && test ! -w /data && ! grep -q ' /data ' /proc/self/mountinfo && test ! -w /objects && test ! -e /run/secrets/distribution",
  );
  await a("sessions", owner);
  const imageId = (service) => compose(true, "images", "-q", service).trim();
  assert(imageId("gallery") && imageId("gallery") === imageId("origin"));
  const state = await a("admin/cdn");
  assert(state.available);
  const config = {
    ...state.config,
    origin: "https://origin.example.com",
    edge: "https://cdn.example.com",
  };
  const save = (revision = state.revision, proof = null) =>
    a("admin/cdn", {
      config,
      revision,
      proof,
      password: owner.password,
      rotate_origin: false,
      rotate_signing: false,
    });
  const keys = await save();
  config.enabled = true;
  const probe = await a("admin/cdn/probe", {});
  const bytes = await (
    await fetch(origin + new URL(probe.first).pathname, {
      headers: { [config.header]: keys.origin_key },
    })
  ).arrayBuffer();
  await save(keys.revision, [...new Uint8Array(bytes)]);
  const version = (await a("assets/" + asset + "/playback")).items[0].id;
  const account = (await a("status")).user.id;
  const tickets = await a("media/tickets", {
    account,
    items: [{ asset, version, start: 0 }],
  });
  const path = new URL(tickets.items[0].ticket.urls[0]).pathname;
  const get = () =>
    fetch(origin + path, { headers: { [config.header]: keys.origin_key } });
  assert.equal((await fetch(origin + "/api/status")).status, 404);
  assert.equal((await fetch(origin + path)).status, 403);
  const data = Buffer.from(await (await get()).arrayBuffer());
  assert.equal(data.length, image.length + 40);
  assert(!data.includes(image.subarray(0, 16)));
  await verifyTls({
    project,
    dir,
    owner,
    path,
    auth: { [config.header]: keys.origin_key },
    cipher: data,
  });
  compose(true, "stop", "origin");
  assert.equal((await fetch(base + "/api/health")).status, 200);
  compose(true, "restart", "gallery");
  compose(true, "up", "-d", "--wait", "--no-build");
  assert.equal((await get()).status, 200);
  await a("sessions", owner);
  const backupPassword = password();
  const proof = { password: owner.password, backupPassword };
  const { taskId } = await a("admin/backups", { ...proof, mode: "server" });
  for (let i = 0; i < 300; i++) {
    const job = await a("admin/backups/" + taskId);
    assert.notEqual(job.phase, "failed");
    if (job.phase === "ready" || job.phase === "done") break;
    await sleep(100);
  }
  const plan = await a("admin/restores/preview", {
    ...proof,
    source: taskId,
    server: true,
  });
  await a("admin/restores/" + plan.id + "/start", {
    ...proof,
    admin: owner.username,
    adminPassword: owner.password,
    confirm: true,
  });
  for (let i = 0; i < 400; i++) {
    await sleep(100);
    const status = await a("status");
    if (!status.maintenance && !status.user) break;
  }
  await a("sessions", owner);
  const restored = await a("admin/cdn");
  assert(!restored.configured && !restored.config.enabled);
  assert.equal((await get()).status, 403);
  config.enabled = false;
  const next = await save(restored.revision);
  assert(
    next.origin_key !== keys.origin_key &&
      next.signing_key !== keys.signing_key,
  );
  const restoredProbe = await a("admin/cdn/probe", {});
  const pull = (path) =>
    fetch(origin + path, { headers: { [config.header]: next.origin_key } });
  const challenge = await pull(new URL(restoredProbe.first).pathname);
  assert.equal(challenge.status, 200);
  config.enabled = true;
  await save(next.revision, [...new Uint8Array(await challenge.arrayBuffer())]);
  const after = await a("media/tickets", {
    account,
    items: [{ asset, version, start: 0 }],
  });
  const newPath = new URL(after.items[0].ticket.urls[0]).pathname;
  assert.notEqual(path, newPath);
  assert.equal((await pull(path)).status, 403);
  assert.equal((await get()).status, 403);
  assert(Buffer.from(await (await pull(newPath)).arrayBuffer()).equals(data));
  console.log(
    "PASS encrypted backup, new active generation, fresh keys and namespace, historical ciphertext",
  );
  const logs = compose(true, "logs", "--no-color");
  for (const sensitive of [
    backupPassword,
    next.origin_key,
    next.signing_key,
    keys.origin_key,
    keys.signing_key,
    tickets.items[0].ticket.key,
    owner.password,
    token,
  ])
    assert(!logs.includes(sensitive));
  console.log(
    "PASS Compose default, encrypted legacy object, isolated pull, stop, restart, log checks",
  );
} finally {
  compose(true, "down", "-v", "--rmi", "local");
  await rm(dir, { recursive: true, force: true });
}
