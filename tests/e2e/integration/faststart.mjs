import { existsSync } from "node:fs";
import { server } from "../support/api.mjs";
import { checkVideoLayout } from "../support/faststart.mjs";

if (process.platform === "linux" && existsSync("/proc/self/fd")) {
  for (const encrypted of [false, true]) {
    const s = await server(0);
    try {
      await checkVideoLayout(s.base, encrypted);
    } finally {
      await s.close();
    }
  }
}
