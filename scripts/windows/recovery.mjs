// Run each crash/recovery suite in a separate process and temporary library.
// Only the test service created by server() can be terminated by these tests.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { access } from "node:fs/promises";
import { delimiter, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

assert.equal(process.platform, "win32");
const app = resolve(process.argv[2]);
await access(join(app, "yochacha.exe"));
await access(join(app, "bin", "ffmpeg.exe"));
const env = Object.fromEntries(
  Object.entries(process.env).filter(
    ([key]) => !/^YOCHACHA_|^YO_TEST_|^PATH$/i.test(key),
  ),
);
env.PATH = join(app, "bin") + delimiter + process.env.PATH;
env.YO_TEST_WINDOWS_APP = app;
for (const name of ["backup-interrupt", "crash", "reset"]) {
  console.log("Running isolated Windows recovery test", name);
  const script = fileURLToPath(
    new URL("../../tests/e2e/integration/" + name + ".mjs", import.meta.url),
  );
  const child = spawnSync(process.execPath, [script], {
    env,
    stdio: "inherit",
    timeout: 240000,
    windowsHide: true,
  });
  assert.ifError(child.error);
  if (child.status !== 0) {
    console.error("FAILED", name);
    process.exitCode = 1;
  }
}
