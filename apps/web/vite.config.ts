import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
export default defineConfig({
  plugins: [vue(), tailwindcss()],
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
