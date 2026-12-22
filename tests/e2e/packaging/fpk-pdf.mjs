// Invoked inside the disposable container in scripts/media/test-fpk.sh.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { once } from "node:events";
import { promisify } from "node:util";
import { chmod, readFile, unlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { client, password } from "../support/api.mjs";
import { pdf } from "../support/pdf.mjs";

const socket = "/var/run/trim_open_gateway_apiscope.socket";
const grant = createServer(async (req, res) => {
  assert.equal(req.url, "/api/v1/trimapp");
  assert.equal(req.headers.authorization, "Bearer test-token");
  let body = "";
  for await (const chunk of req) body += chunk;
  const msg = JSON.parse(body);
  assert.equal(msg.appName, "yochacha");
  assert.equal(msg.req, "trim.file.getSharedAccessibleFolders");
  res.end(
    JSON.stringify({
      code: 0,
      reqId: msg.reqId,
      data: { paths: ["/library"] },
    }),
  );
});
function launch(action) {
  execFileSync("runuser", ["-u", "yochacha", "--", "/pkg/cmd/main", action], {
    stdio: "inherit",
  });
}
const original = pdf(6, 1200000);
await writeFile("/library/Book.pdf", original, { mode: 0o444 });
grant.listen(socket);
await once(grant, "listening");
await chmod(socket, 0o666);
try {
  // A different server can return the exact health payload during startup.
  // Keep its event loop running while the package script waits.
  const occupied = createServer((_, res) => res.end('{"status":"ok"}'));
  occupied.listen(4380, "127.0.0.1");
  await once(occupied, "listening");
  try {
    await assert.rejects(
      promisify(execFile)("runuser", [
        "-u",
        "yochacha",
        "--",
        "/pkg/cmd/main",
        "start",
      ]),
      (err) => err.code === 1 && err.stderr.includes("端口 4380 已被占用"),
    );
    assert.equal((await fetch("http://127.0.0.1:4380/api/health")).status, 200);
  } finally {
    occupied.close();
    await once(occupied, "close");
  }
  launch("start");
  try {
    launch("status");
    // Simulate an interrupted handoff with a live child and no port record.
    await unlink("/pkgvar/yochacha.port");
    launch("start");
    launch("status");
    const api = client("http://127.0.0.1:4380");
    const owner = { username: "owner", password: password() };
    await api("setup", { ...owner, locale: "zh-CN", encrypted: false });
    await api("sessions", owner);
    const root = (await api("fnos/roots")).items[0].source;
    const scan = await api("fnos/scans", { items: [root] });
    assert.deepEqual(
      scan.items.map((item) => item.kind),
      ["pdf"],
    );
    await api("fnos/imports", {
      request: scan.id,
      scan: scan.id,
      processing: {},
      order: [0],
      destinations: [
        { index: 0, folder: scan.items[0].folder, group: "new:Books" },
      ],
    });
    let item;
    for (let i = 0; i < 200 && !item; i++) {
      await sleep(200);
      [item] = (await api("gallery?view=assets&format=pdf")).items;
    }
    assert.ok(item, JSON.stringify(await api("fnos/imports")));
    assert.equal(item.pdfPages, 6);
    const path = "assets/" + item.id;
    const preview = await api(path + "/variants/" + item.thumbnail);
    assert.equal(preview.toString("ascii", 8, 12), "WEBP");
    const { version } = await api(path + "/reading-position");
    assert.deepEqual(await api(path + "/variants/" + version), original);
    assert.deepEqual(await readFile("/library/Book.pdf"), original);
  } finally {
    launch("stop");
  }
  console.log("fnOS package PDF import, cover, page count and original OK");
} finally {
  grant.close();
}
