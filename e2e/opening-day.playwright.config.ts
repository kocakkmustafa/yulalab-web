import path from "node:path";
import { defineConfig, devices } from "@playwright/test";

/**
 * The browser walk of the full opening (e2e/opening-day.walk.ts). It starts no server: it walks the address it is given,
 * and it only reads.
 *
 *   OPENING_URL=https://... pnpm exec playwright test --config e2e/opening-day.playwright.config.ts
 *
 * A trial on this computer, with a database of its own: scripts/opening-local.ts.
 */
if (!process.env.OPENING_URL) throw new Error("OPENING_URL is not set: give the origin to walk, for example http://127.0.0.1:3000");

export default defineConfig({
  testDir: __dirname,
  testMatch: /opening-day\.walk\.ts$/,
  outputDir: path.resolve(__dirname, "../test-results/opening-day"),
  workers: 1,
  retries: 0,
  forbidOnly: !!process.env.CI,
  reporter: "list",
  timeout: 300_000,
  use: { ...devices["Desktop Chrome"], baseURL: process.env.OPENING_URL, locale: "en-US", trace: "retain-on-failure" },
});
