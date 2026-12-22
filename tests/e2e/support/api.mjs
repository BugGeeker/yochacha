import { spawn, execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { hash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("../../../", import.meta.url));
export const password = () => randomUUID();
// Upgrade and packaging tests may start a pre-PoW executable on the same port.
const externalServers = new Set();
export async function server(port = 4498, initialBinary, secure = false) {
  const app = process.platform === "win32" && process.env.YO_TEST_WINDOWS_APP;
  const current = app
    ? join(app, "yochacha.exe")
    : resolve(root, process.env.YO_TEST_API_BINARY ?? "target/debug/yochacha");
  // Choose a free loopback port for parallel suites, then keep it on restart.
  if (app || port === 0 || process.env.YO_TEST_DYNAMIC_PORTS === "1") {
    const probe = createServer();
    probe.listen(0, "127.0.0.1");
    await once(probe, "listening");
    port = probe.address().port;
    await new Promise((resolve) => probe.close(resolve));
  }
  const data = await mkdtemp(join(tmpdir(), "yo-test-")),
    token = randomUUID();
  const base = "http://127.0.0.1:" + port;
  // Keep test servers offline and independent of real releases.
  await writeFile(
    join(data, "release-check.json"),
    JSON.stringify({ checked_at: Math.floor(Date.now() / 1000), tag: null }),
  );
  let child;
  async function start(binary = current) {
    child = spawn(binary, [], {
      cwd: app || root,
      windowsHide: true,
      env: {
        ...process.env,
        ...(app ? { YOCHACHA_TRAY: "1" } : {}),
        ...(binary === initialBinary ? { YOCHACHA_SETUP_TOKEN: token } : {}),
        YOCHACHA_DATA: data,
        YOCHACHA_BACKUPS: join(data, "backups"),
        YOCHACHA_WEB: app
          ? join(app, "web")
          : process.env.YO_TEST_WEB_DIST || resolve(root, "apps/web/dist"),
        YOCHACHA_MEDIA: join(data, "objects"),
        YOCHACHA_BIND: "127.0.0.1:" + port,
        YOCHACHA_SECURE: secure ? "1" : "0",
      },
      stdio: app
        ? ["pipe", "pipe", "inherit"]
        : [
            "ignore",
            process.env.YO_TEST_SERVER_LOG === "1" ? "inherit" : "ignore",
            "inherit",
          ],
    });
    if (app) {
      // Require this child's private readiness signal before any destructive
      // test request. An unrelated listener cannot satisfy this check.
      const lines = createInterface({ input: child.stdout });
      try {
        const [line] = await once(lines, "line", {
          signal: AbortSignal.timeout(30000),
        });
        if (line !== "READY")
          throw Error("Windows service startup failed: " + line);
        return;
      } catch (error) {
        await stop();
        throw error;
      } finally {
        lines.close();
      }
    }
    // Intel macOS binaries may need a cold translation pass on Apple silicon.
    const deadline =
      performance.now() +
      Number(
        process.env.YO_TEST_START_TIMEOUT_MS ??
          (process.env.YO_TEST_START ? 90000 : 7500),
      );
    while (performance.now() < deadline) {
      await sleep(75);
      if (child.exitCode !== null || child.signalCode !== null)
        throw Error("服务启动失败");
      if (
        await fetch(base + "/api/health", { signal: AbortSignal.timeout(2000) })
          .then((r) => r.ok)
          .catch(() => false)
      )
        return;
    }
    await stop();
    throw Error("服务超时");
  }
  async function stop(signal = "SIGTERM") {
    if (child.exitCode === null && child.signalCode === null && !child.killed) {
      const done = new Promise((r) => child.once("exit", r));
      if (!child.kill(signal) && app)
        throw Error("Failed to stop disposable test service");
      await done;
    }
  }
  await start(initialBinary);
  if (initialBinary) externalServers.add(base);
  return {
    base,
    get pid() {
      return child.pid;
    },
    data,
    token,
    stop,
    restart: async () => {
      await stop();
      externalServers.delete(base);
      await start();
    },
    close: async () => {
      externalServers.delete(base);
      await stop();
      await rm(data, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}
export async function loginBody(base, credentials, cookie = "") {
  const r = await fetch(base + "/api/sessions/challenge", {
    headers: { cookie },
  });
  if (r.status === 404 && externalServers.has(base)) return credentials;
  if (!r.ok) throw Error("Login challenge HTTP " + r.status);
  return withLoginProof(credentials, await r.json());
}

export function withLoginProof(credentials, challenge) {
  const { salt, target, limit } = challenge;
  for (let number = 0; number < limit; number++) {
    if (hash("sha256", salt + number) === target)
      return { ...credentials, proof: { challenge, number } };
  }
  throw Error("Unsolvable login challenge");
}

export function client(base) {
  let session = "",
    device = "";
  return async function request(
    path,
    body,
    method = body ? "POST" : "GET",
    expect = 200,
    extra = {},
    rawResponse = false,
  ) {
    const cookie = [session, path.startsWith("sessions") && device]
      .filter(Boolean)
      .join("; ");
    if (path === "sessions" && method === "POST")
      body = await loginBody(base, body, cookie);
    const streaming = body instanceof ReadableStream;
    const r = await fetch(base + "/api/" + path, {
      method,
      headers: {
        connection: "close",
        "content-type":
          Buffer.isBuffer(body) || streaming
            ? "application/octet-stream"
            : "application/json",
        "x-yochacha": "1",
        cookie,
        ...extra,
      },
      body: Buffer.isBuffer(body) || streaming ? body : JSON.stringify(body),
      ...(streaming ? { duplex: "half" } : {}),
    });
    for (const line of r.headers.getSetCookie()) {
      const pair = line.split(";")[0];
      if (/^(?:__Host-)?yo_session=/.test(pair)) session = pair;
      if (/^(?:__Host-)?yo_device=/.test(pair)) device = pair;
    }
    if (r.status !== expect)
      throw Error(
        method + " " + path + " expected " + expect + " got " + r.status,
      );
    if (rawResponse) return r;
    if (method !== "HEAD" && r.headers.get("content-type")?.includes("json"))
      return r.json();
    return Buffer.from(await r.arrayBuffer());
  };
}
export function fixture(video = false, silent = false) {
  const ff = [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    video
      ? "testsrc2=size=320x180:duration=2:rate=24"
      : "testsrc2=size=604x402",
  ];
  const args = video
    ? [
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:duration=2",
        "-c:v",
        "libx264",
        "-crf",
        "10",
        ...(silent ? ["-an"] : ["-c:a", "aac"]),
        "-movflags",
        "frag_keyframe+empty_moov",
        "-f",
        "mp4",
      ]
    : ["-frames:v", "1", "-f", "image2pipe", "-c:v", "png"];
  return execFileSync("ffmpeg", [...ff, ...args, "pipe:1"], {
    maxBuffer: 10e6,
  });
}
export async function submitFile(
  req,
  data,
  name,
  group,
  kind = "image",
  processing = {},
) {
  const batch = await req("imports", {
    request: randomUUID(),
    items: [{ name, group, kind }],
    processing,
  });
  const asset = batch.items[0];
  await req("imports/" + batch.id + "/items/" + asset, data, "PUT");
  await req("imports/" + batch.id + "/commit", {});
  await req("imports/" + batch.id + "/commit", {});
  return asset;
}

// Jobs may finish in any order. A batch query returns only unfinished jobs.
export async function publishedBatch(req, batch) {
  for (let i = 0; i < 600; i++) {
    const { total, items } = await req("jobs?batch=" + batch.id + "&limit=1");
    if (total === 0) return;
    if (items[0]?.state === "failed") throw Error(JSON.stringify(items[0]));
    await sleep(100);
  }
  throw Error("Batch publication timeout " + batch.id);
}
export async function backupTask(req, id) {
  const task = (await req("admin/backups")).items.find((t) => t.id === id);
  if (!task) throw Error("Missing backup task " + id);
  return task;
}

export async function activeJobs(req) {
  const { groups } = await req("jobs");
  const batches = await Promise.all(
    groups.map(({ id }) => req("jobs?batch=" + id + "&limit=500")),
  );
  return batches.flatMap((batch) => batch.items);
}
export async function published(req, asset) {
  for (let i = 0; i < 600; i++) {
    const { items } = await req("jobs?history=true&limit=500");
    const job =
      items.find((j) => j.id === asset) ??
      (await activeJobs(req)).find((j) => j.id === asset);
    if (job?.state === "done") return job;
    if (job?.state === "failed") throw Error(JSON.stringify(job));
    await sleep(100);
  }
  throw Error("Publication timeout " + asset);
}
export async function importFile(req, ...args) {
  const asset = await submitFile(req, ...args);
  await published(req, asset);
  return asset;
}
