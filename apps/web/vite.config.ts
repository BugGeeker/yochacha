import { readdirSync, readFileSync } from "node:fs";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import { startup } from "./vite.startup";
export default defineConfig({
  plugins: [
    startup(),
    vue(),
    tailwindcss(),
    {
      name: "pdf-resources",
      apply: "build",
      generateBundle() {
        this.emitFile({
          type: "asset",
          fileName: "licenses/pdfjs.txt",
          source: readFileSync("node_modules/pdfjs-dist/LICENSE"),
        });
        for (const dir of ["cmaps", "standard_fonts", "wasm"]) {
          const root = "node_modules/pdfjs-dist/" + dir;
          for (const file of readdirSync(root))
            this.emitFile({
              type: "asset",
              fileName: "assets/pdf/" + dir + "/" + file,
              source: readFileSync(root + "/" + file),
            });
        }
      },
    },
  ],
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    fs: {
      strict: true,
      allow: [".", "../../packages", "../../node_modules"],
      deny: [
        ".env",
        ".env.*",
        "*.{crt,pem,key,sqlite,sqlite-wal,sqlite-shm}",
        "**/.git/**",
        "**/data/**",
        "**/setup-token",
      ],
    },
    proxy: { "/api": { target: "http://127.0.0.1:4380" } },
  },
});
