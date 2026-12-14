import { defineConfig } from "vite";
export default defineConfig({
  plugins: [
    {
      name: "worker-location",
      resolveImportMeta(property) {
        if (property === "url") return "self.location.href";
      },
    },
  ],
  build: {
    emptyOutDir: false,
    lib: {
      entry: "src/features/media/worker.ts",
      name: "MediaWorker",
      formats: ["iife"],
      fileName: () => "media-worker.js",
    },
  },
});
