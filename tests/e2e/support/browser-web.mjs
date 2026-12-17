import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Vite clears dist during a build. Pin one complete web bundle for all
// browsers and server restarts in this run, including page reloads.
export default async function snapshotWeb() {
  if (process.platform === "win32" && process.env.YO_TEST_WINDOWS_APP) return;
  const source =
    process.env.YO_TEST_WEB_DIST ||
    fileURLToPath(new URL("../../../apps/web/dist/", import.meta.url));
  const dir = await mkdtemp(join(tmpdir(), "yo-browser-web-"));
  const cleanup = () => rm(dir, { recursive: true, force: true });
  try {
    const entry = await readFile(join(source, "index.html"));
    await cp(source, dir, { recursive: true });
    if (
      !entry.equals(await readFile(join(dir, "index.html"))) ||
      !entry.equals(await readFile(join(source, "index.html")))
    ) {
      throw new Error("前端构建在复制期间发生变化，请在构建完成后重试");
    }
    process.env.YO_TEST_WEB_DIST = dir;
    return cleanup;
  } catch (error) {
    await cleanup();
    throw error;
  }
}
