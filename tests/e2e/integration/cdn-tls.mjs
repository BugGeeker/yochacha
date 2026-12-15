// 只在测试项目私有网络中运行。临时 CA 仅交给本次测试的 HTTPS 客户端。
import { execFileSync } from "node:child_process";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { request } from "node:https";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import { withLoginProof } from "../support/api.mjs";
export async function verifyTls({ project, dir, owner, path, auth, cipher }) {
  const tls = dir + "/tls";
  await mkdir(tls);
  await writeFile(
    tls + "/cert.conf",
    `[req]
distinguished_name=dn
prompt=no
x509_extensions=san
[dn]
CN=gallery.example.com
[san]
subjectAltName=DNS:gallery.example.com,DNS:origin.example.com,DNS:cdn.example.com
`,
  );
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      "privkey.pem",
      "-out",
      "fullchain.pem",
      "-days",
      "1",
      "-config",
      "cert.conf",
    ],
    { cwd: tls, stdio: "pipe" },
  );
  const ca = await readFile(tls + "/fullchain.pem");
  const conf =
    (await readFile("deploy/cdn/nginx.conf", "utf8")) +
    "\n" +
    (await readFile("deploy/cdn/self-hosted.conf", "utf8"));
  await writeFile(
    tls + "/default.conf",
    conf
      .replaceAll(/\/etc\/letsencrypt\/live\/[a-z]+\.example\.com\//g, "/tls/")
      .replaceAll("127.0.0.1:4380", "gallery:4380")
      .replaceAll("127.0.0.1:4381", "origin:4381"),
  );
  const docker = (...args) =>
    execFileSync("docker", args, { encoding: "utf8" }).trim();
  const id = docker(
    "run",
    "-d",
    "--network",
    project + "_default",
    "-p",
    "127.0.0.1::443",
    "-v",
    tls + ":/tls:ro",
    "-v",
    tls + "/default.conf:/etc/nginx/conf.d/default.conf:ro",
    "--entrypoint",
    "nginx",
    "nginx:1.28-alpine",
    "-g",
    "daemon off;",
  );
  try {
    const port = Number(docker("port", id, "443/tcp").split(":").pop());
    function get(host, path, headers = {}, body) {
      const servername = host + ".example.com";
      return new Promise((resolve, reject) => {
        const req = request(
          {
            hostname: "127.0.0.1",
            servername,
            headers: { host: servername, ...headers },
            port,
            ca,
            path,
            method: body ? "POST" : "GET",
            agent: false,
            timeout: 5000,
          },
          (res) => {
            const chunks = [];
            res.on("data", (chunk) => chunks.push(chunk));
            res.on("error", reject);
            res.on("end", () =>
              resolve({
                status: res.statusCode,
                headers: res.headers,
                bytes: Buffer.concat(chunks),
              }),
            );
          },
        );
        req.on("error", reject);
        req.on("timeout", () => req.destroy(Error("TLS timeout")));
        req.end(body);
      });
    }
    for (let i = 0; i < 50; i++) {
      if (
        (await get("gallery", "/api/health").catch(() => null))?.status === 200
      )
        break;
      await sleep(100);
    }
    const challenge = await get("gallery", "/api/sessions/challenge");
    assert.equal(challenge.status, 200);
    const login = await get(
      "gallery",
      "/api/sessions",
      { "content-type": "application/json", "x-yochacha": "1" },
      JSON.stringify(withLoginProof(owner, JSON.parse(challenge.bytes))),
    );
    assert.equal(login.status, 200);
    for (const name of ["__Host-yo_session=", "__Host-yo_device="]) {
      const cookie = login.headers["set-cookie"].find((line) =>
        line.startsWith(name),
      );
      assert(
        cookie?.includes("Secure") &&
          cookie.includes("Path=/;") &&
          cookie.includes("SameSite=Strict") &&
          cookie.includes("HttpOnly") &&
          !cookie.includes("Domain="),
      );
    }
    const worker = await get("gallery", "/media-worker.js");
    assert.equal(worker.status, 200);
    assert.equal(worker.headers["cache-control"], "no-store");
    assert(
      worker.headers["content-security-policy"].includes("wasm-unsafe-eval"),
    );
    assert.equal((await get("origin", "/api/sessions")).status, 404);
    assert.equal((await get("cdn", "/api/media/tickets")).status, 404);
    assert.equal((await get("origin", path)).status, 403);
    assert.equal(
      (await get("gallery", path, { host: "origin.example.com" })).status,
      421,
    );
    const r = await get("origin", path, auth);
    assert.equal(
      r.headers["access-control-allow-origin"],
      "https://gallery.example.com",
    );
    assert(r.bytes.equals(cipher));
    const logs = docker("logs", id);
    assert(
      !logs.includes(owner.password) && !logs.includes(Object.values(auth)[0]),
    );
    console.log(
      "PASS Nginx TLS, SNI, cookie scope, worker CSP, CORS, ciphertext",
    );
  } finally {
    docker("rm", "-f", id);
  }
}
