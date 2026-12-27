import path from "node:path";
import { defineConfig, devices } from "@playwright/test";

/**
 * YL-088: the paths a visitor needs, in the two engines the other browser tests do not use (CI job `engines-e2e`, one run each).
 *   pnpm exec playwright test --config .github/ci/engines.playwright.config.ts --project=firefox-desktop
 * A configuration of its own: playwright.config.ts starts Chromium with a switch only Chromium knows, over plain http.
 * Needs a build with LEADS_ENABLED=1, STUDIO_ENABLED=true, NEXT_PUBLIC_ATTRIBUTION_ENABLED=1 and NEXT_PUBLIC_FIELD_SPEED_ENABLED=1.
 * WebKit here is not Safari on an iPhone: what only a real phone shows stays with a person.
 */
const root = path.resolve(__dirname, "../..");
const port = Number(process.env.YULA_E2E_PORT ?? "4320");
if (!Number.isInteger(port) || port < 1024 || port > 65534) throw new Error("Invalid YULA_E2E_PORT");
const address = `https://127.0.0.1:${port}`;

export default defineConfig({
  testDir: __dirname,
  testMatch: /engines\.e2e\.ts$/,
  outputDir: path.join(root, "test-results"),
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  timeout: 90_000, // one walk opens ten pages and goes down each of them
  reporter: "list",
  use: { baseURL: address, ignoreHTTPSErrors: true, locale: "tr-TR", trace: "retain-on-failure" },
  projects: [
    // The early language list needs the wide window, a finger needs a phone. Which case runs where stands by name in tests/ci-required-gate.test.ts.
    { name: "webkit-phone", grepInvert: /a language chosen before the scripts are there/, use: { ...devices["iPhone 15"] } },
    { name: "webkit-desktop", grepInvert: /\(finger\)$/, use: { ...devices["Desktop Safari"], viewport: { width: 1440, height: 900 } } },
    { name: "firefox-desktop", grepInvert: /\(finger\)$/, use: { ...devices["Desktop Firefox"], viewport: { width: 1440, height: 900 } } },
  ],
  webServer: {
    command: `node .github/ci/https-front.mjs ${port}`,
    cwd: root,
    url: `${address}/api/health`,
    ignoreHTTPSErrors: true,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
