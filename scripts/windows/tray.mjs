// Run only with the isolated --lab installer in a regular interactive session.
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import {
  access,
  mkdtemp,
  readFile,
  readdir,
  rm,
  rmdir,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import {
  client,
  fixture,
  importFile,
  password,
} from "../../tests/e2e/support/api.mjs";

assert.equal(process.platform, "win32");
const setup = resolve(process.argv[2]);
const root = join(process.env.LOCALAPPDATA, "Yochacha-Lab2");
const app = join(root, "App");
const config = join(root, "desktop.txt");
const tray = join(app, "YochachaTray.exe");
const remove = join(app, "Uninstall.exe");
await assert.rejects(access(root), { code: "ENOENT" });
const listener = createServer();
listener.listen(0, "127.0.0.1");
await once(listener, "listening");
const port = listener.address().port;
await new Promise((done) => listener.close(done));
const library = await mkdtemp(join(tmpdir(), "私匣 Tray "));
const base = "http://127.0.0.1:" + port;
const options = { windowsHide: true, timeout: 90000 };
const a = client(base);
const install = () => execFileSync(setup, ["/S"], options);
// NSIS starts a temporary uninstaller and returns from the original process.
async function uninstalled() {
  const key = String.raw`HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\Yochacha-Lab2`;
  for (let n = 0; n < 300; n++) {
    const entries = await readdir(app).catch((e) => {
      if (e.code !== "ENOENT") throw e;
      return null;
    });
    if (entries === null) {
      try {
        execFileSync("reg.exe", ["query", key, "/reg:64"], {
          stdio: "ignore",
          windowsHide: true,
        });
      } catch (e) {
        if (e.status === 1) return;
        throw e;
      }
    }
    await sleep(100);
  }
  throw Error(
    "Uninstall timeout: " +
      JSON.stringify(await readdir(app).catch((e) => e.code)),
  );
}
const uninstall = () => execFileSync(remove, ["/S"], options);
let proc;
async function launch() {
  proc = spawn(tray, ["--startup"], {
    stdio: "ignore",
    env: { ...process.env, YOCHACHA_SECURE: "0" },
  });
  for (let n = 0; n < 100; n++) {
    await sleep(200);
    assert.equal(proc.exitCode, null);
    if (
      await fetch(base + "/api/health")
        .then((r) => r.ok)
        .catch(() => false)
    )
      return;
  }
  throw Error("Tray startup timeout. Check the tray dialog or service.log");
}
async function stopped() {
  for (let i = 0; i < 100 && proc.exitCode === null; i++) await sleep(100);
  assert.equal(proc.exitCode, 0);
  assert.equal(
    await fetch(base + "/api/health")
      .then((r) => r.ok)
      .catch(() => false),
    false,
  );
}
try {
  install();
  await writeFile(join(library, ".yochacha-windows"), "");
  await writeFile(
    join(library, "release-check.json"),
    JSON.stringify({ checked_at: Math.floor(Date.now() / 1000), tag: null }),
  );
  await writeFile(config, library + "\r\n" + port + "\r\n", { flag: "wx" });
  process.env.PATH = join(app, "bin") + delimiter + process.env.PATH;
  await launch();
  assert.equal((await a("status")).setup, true);
  const login = { username: "owner", password: password() };
  await a("setup", { ...login, locale: "zh-CN", encrypted: false });
  await a("sessions", login);
  const user = (await a("status")).user;
  assert(user);
  const id = await importFile(a, fixture(), "sample.png", "", "image");
  const file =
    "assets/" + id + "/variants/" + (await a("assets/" + id + "/playback")).id;
  const bytes = await a(file);
  assert(bytes.length > 0);
  console.log("PASS tray startup, loopback child, login and sample image");
  install();
  await stopped();
  await launch();
  assert.deepEqual((await a("status")).user, user);
  assert.deepEqual(await a(file), bytes);
  console.log("PASS in-place reinstall with running tray");
  uninstall();
  await stopped();
  await uninstalled();
  assert((await readFile(config, "utf8")).includes(library));
  install();
  await launch();
  assert.deepEqual((await a("status")).user, user);
  assert.deepEqual(await a(file), bytes);
  execFileSync(tray, ["--stop"], options);
  await stopped();
  console.log("PASS uninstall, retained library, login session and tray stop");
  execFileSync(
    process.execPath,
    [fileURLToPath(new URL("./smoke.mjs", import.meta.url)), app],
    { stdio: "inherit", timeout: 260000 },
  );
  uninstall();
  await uninstalled();
  for (const file of [config, join(root, "service.log")])
    await rm(file, { force: true });
  await rmdir(root);
  await rm(library, { recursive: true, force: true, maxRetries: 5 });
  console.log("PASS complete Windows lab, login and image retained");
} catch (error) {
  console.error("Test files retained for inspection", root, library);
  throw error;
}
