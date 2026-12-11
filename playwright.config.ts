import { defineConfig, devices } from "@playwright/test";
import { LOCAL_ONLY_BROWSER_ARGS } from "./.github/ci/browser-options";
import { E2E_MOTION_CONSENT_ENDPOINT } from "./e2e/motion-consent-endpoint";

// Lighthouse/CWV kapısı ayrı: scripts/lighthouse.mjs (CI job `lighthouse`, port 4191, raporlar).
const port = Number(process.env.YULA_E2E_PORT ?? "4173");
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Invalid YULA_E2E_PORT");

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  // Several suites visit the WebGL homepage. Parallel browser workers exhaust
  // the finite headless GPU/context pool and make otherwise healthy routes
  // time out; one worker is both faster and deterministic for this project.
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: {
    launchOptions: { args: LOCAL_ONLY_BROWSER_ARGS },
    baseURL: `http://127.0.0.1:${port}`,
    trace: "on-first-retry",
    // Pin the browser's Accept-Language to the site's default locale (TR).
    // Without this, Chromium's host-OS locale leaks in and next-intl's
    // "as-needed" prefix strategy can content-negotiate "/" to English,
    // making unprefixed-route tests flaky depending on the machine/CI
    // runner's locale.
    locale: "tr-TR",
  },
  // Two modes, each meant for its own build (see .github/ci/README.md):
  //  - production: build WITHOUT NEXT_PUBLIC_W8_EXPERIENCE (2D homepage; the release gate). Runs every spec except the
  //    3D experience spec files, minus the individual tests below that wait for the 3D scene's DOM signature.
  //  - w8-regression: build WITH NEXT_PUBLIC_W8_EXPERIENCE=1. Runs the 3D experience spec files and every spec file that
  //    contains a test of that kind (those files run whole, so every excluded test lands here).
  // Spec files are not edited; the split lives here and in ci.yml. A test that runs in neither mode cannot exist: every
  // test excluded from production lives in a file that w8-regression matches.
  projects: [
    {
      name: "production",
      use: { ...devices["Desktop Chrome"] },
      testIgnore: /[\\/]experience[^\\/]*\.spec\.ts$/,
      grepInvert: new RegExp(
        [
          "a11y-keyboard-320\\.spec\\.ts .*the 3D scene is replaced by the static experience",
          "accessibility\\.spec\\.ts .*visible control labels remain inside their accessible names",
          "accessibility\\.spec\\.ts .*3D homepage .* stage has no serious or critical violations",
          "accessibility\\.spec\\.ts .*reduced-motion homepage document has no serious",
          "consulting\\.spec\\.ts .*consulting flow at 1440px",
          "home-doors\\.spec\\.ts .*strip sits after the journey, outside YulaExperience",
          "home-doors\\.spec\\.ts .*home opens without a card, the four doors are visible",
          "home-scene-7\\.spec\\.ts .*live targets answer 200 and a click opens them",
          "home-scene-7\\.spec\\.ts .*Tab walks the five door links in reading order",
          "home-scenes\\.spec\\.ts .*direct link /#scene-n lands on its scene",
          "home-scenes\\.spec\\.ts .*reduced motion renders the same seven headings in the static journey",
          "home-scenes\\.spec\\.ts .*a broken percent-escape neither throws",
          "home-scenes\\.spec\\.ts .*no AudioContext is created or resumed",
          "mobile-static-default\\.spec\\.ts .*without WebGL the linear document is the fallback",
          "mobile-static-default\\.spec\\.ts .*desktop keeps 3D as the default",
        ].join("|"),
      ),
    },
    {
      name: "w8-regression",
      use: { ...devices["Desktop Chrome"] },
      grepInvert: /@flag-off/,
      testMatch: [
        /[\\/]experience[^\\/]*\.spec\.ts$/,
        /[\\/]a11y-keyboard-320\.spec\.ts$/,
        /[\\/]accessibility\.spec\.ts$/,
        /[\\/]consulting\.spec\.ts$/,
        /[\\/]home-doors\.spec\.ts$/,
        /[\\/]home-scene-7\.spec\.ts$/,
        /[\\/]home-scenes\.spec\.ts$/,
        /[\\/]mobile-static-default\.spec\.ts$/,
      ],
    },
  ],
  webServer: {
    // Assumes `pnpm build` already ran (see the roadmap's own Run sequence
    // and the "Build" step in ci.yml, both immediately before this) — not
    // rebuilding here avoids paying for the ~400-page SSG build twice per
    // CI run. Run `pnpm build` yourself first for local `pnpm test:e2e`.
    command: `pnpm exec next start -p ${port}`,
    // Points /motion/consent at a fake Supabase project that the specs intercept;
    // never set on the provider (see src/data/motion-consent-config.ts).
    env: { YULA_MOTION_CONSENT_ENDPOINT: E2E_MOTION_CONSENT_ENDPOINT },
    // Keep the readiness probe on the public default-locale entry point.
    // Do not bind `next start` to 127.0.0.1: Next 15 normalizes loopback
    // rewrites to localhost, which can turn next-intl's internal /tr rewrite
    // into a local-only redirect loop (vercel/next.js#94745).
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
