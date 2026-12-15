import { mergeConfig } from "vite";
import { swagger } from "./swagger";
import config from "./vite.config";

export default mergeConfig(config, {
  plugins: [swagger()],
  // Avoid a dependency re-bundle on the first login Worker request.
  optimizeDeps: { include: ["@noble/hashes/sha2.js", "@noble/hashes/utils.js"] },
  server: {
    port: Number(process.env.YOCHACHA_DEV_WEB_PORT || 5173),
    proxy: {
      "/media-worker.js": {
        target:
          "http://127.0.0.1:" + (process.env.YOCHACHA_DEV_API_PORT || 4380),
      },
      "/api": {
        target:
          "http://127.0.0.1:" + (process.env.YOCHACHA_DEV_API_PORT || 4380),
      },
    },
  },
});
