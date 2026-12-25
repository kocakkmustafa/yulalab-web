import path from "node:path";
import { defineConfig, devices } from "@playwright/test";
import { LOCAL_ONLY_BROWSER_ARGS } from "../../.github/ci/browser-options";
import { E2E_MOTION_CONSENT_ENDPOINT } from "../../e2e/motion-consent-endpoint";

/**
 * YL-045: the full candidate, 3D opening and every form on in ONE build. The other jobs build one or the other. The
 * settings come from the list of the day, so build and tests see exactly those:
 *
 *   node scripts/ops/cut-over-check.mjs env >> "$GITHUB_ENV"
 *   pnpm build
 *   pnpm exec playwright test --config scripts/ops/candidate.playwright.config.ts
 *
 * Two servers from that one build. `both-sets` is the candidate itself, with the check against robots on. The existing
 * specs answer that check with their own made-up challenges or expect it off, so they get a server where it is off.
 */
const root = path.resolve(__dirname, "../..");
const port = Number(process.env.YULA_E2E_PORT ?? "4194");
if (!Number.isInteger(port) || port < 1024 || port > 65534) throw new Error("Invalid YULA_E2E_PORT");
for (const [name, value] of [["NEXT_PUBLIC_W8_EXPERIENCE", "1"], ["NEXT_PUBLIC_JOURNEY_PAGES", "1"], ["LEADS_ENABLED", "1"], ["STUDIO_ENABLED", "true"], ["ALTCHA_ENABLED", "1"]]) {
  if (process.env[name] !== value) throw new Error(`${name} is not on: take the settings from cut-over-check.mjs env, also for the build`);
}

/** Made up here for the test servers; signs nothing anywhere else. */
export const TEST_KEY = "candidate-e2e-only-not-a-secret-0123456789abcdef";

const server = (at: number, env: Record<string, string>) => ({
  command: `pnpm exec next start -p ${at}`,
  cwd: root,
  env: { YULA_MOTION_CONSENT_ENDPOINT: E2E_MOTION_CONSENT_ENDPOINT, ...env },
  url: `http://127.0.0.1:${at}`,
  reuseExistingServer: false,
  timeout: 60_000,
});
const spec = (...names: string[]) => names.map((name) => new RegExp(`[\\\\/]${name}\\.spec\\.ts$`));
const checkOff = { ...devices["Desktop Chrome"], baseURL: `http://127.0.0.1:${port + 1}` };

export default defineConfig({
  outputDir: path.join(root, "test-results"),
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: "list",
  use: { launchOptions: { args: LOCAL_ONLY_BROWSER_ARGS }, trace: "retain-on-failure", locale: "tr-TR" },
  projects: [
    { name: "both-sets", testDir: __dirname, testMatch: /candidate\.e2e\.ts$/, use: { ...devices["Desktop Chrome"], baseURL: `http://127.0.0.1:${port}` } },
    { name: "forms", testDir: path.join(root, "e2e"), testMatch: spec("contact", "deletion-form", "form-no-js"), use: checkOff },
    { name: "opening", testDir: path.join(root, "e2e"), testMatch: spec("experience-menu-focus", "experience-section-focus", "home-scene-7"), grepInvert: /@hardware-webgl/, use: checkOff },
    // YL-104: the products list as it goes out, without the scene that CI job measurement-e2e has on. The walk by keyboard needs the
    // question about counting, which is off on the day: it stays in that job.
    { name: "new-look", testDir: path.join(root, "e2e"), testMatch: spec("journey-projects"), grepInvert: /every row by keyboard/, use: checkOff },
    // The form cases of these two specs exist only with LEADS_ENABLED=1; the 3D shards build without it.
    { name: "opening-form", testDir: path.join(root, "e2e"), testMatch: spec("experience-everyone-keyboard", "experience-everyone-tree"), grep: /contact form/, use: checkOff },
  ],
  webServer: [server(port, { ALTCHA_HMAC_KEY: TEST_KEY }), server(port + 1, { ALTCHA_ENABLED: "0" })],
});
