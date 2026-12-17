import { defineConfig } from "@playwright/test";
const browserName = process.env.YO_BROWSER || "chromium";
export default defineConfig({
  testMatch: "**/*.spec.mjs",
  globalSetup: "./support/browser-web.mjs",
  timeout: 80000,
  workers: 1,
  expect: { timeout: 10000 },
  use: {
    locale:"zh-CN",
    browserName,
    channel: browserName === "chromium" ? "chrome" : undefined,
    screenshot: "off",
    trace: "off",
    video: "off",
    reducedMotion: "reduce",
  },
  reporter: "list",
});
