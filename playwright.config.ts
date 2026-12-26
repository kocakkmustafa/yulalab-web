import { defineConfig, devices } from "@playwright/test";
import { LOCAL_ONLY_BROWSER_ARGS } from "./.github/ci/browser-options";
import { E2E_MOTION_CONSENT_ENDPOINT } from "./e2e/motion-consent-endpoint";

// Lighthouse/CWV kapısı ayrı: scripts/lighthouse.mjs (CI job `lighthouse`, port 4191, raporlar).
const port = Number(process.env.YULA_E2E_PORT ?? "4173");
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Invalid YULA_E2E_PORT");

// Two modes, each meant for its own build (see .github/ci/README.md). ONE source for the split:
//  - production: build WITHOUT NEXT_PUBLIC_W8_EXPERIENCE (2D homepage; the release gate). Runs every spec except the
//    3D experience spec files (EXPERIENCE_SPEC_FILES), minus the individual tests listed in FLAG_ON_ONLY_TESTS (they
//    wait for the 3D scene's DOM signature).
//  - w8-regression: build WITH NEXT_PUBLIC_W8_EXPERIENCE=1. Runs EXPERIENCE_SPEC_FILES and every spec file named in
//    FLAG_ON_ONLY_TESTS WHOLE. Both projects derive from these two constants, so a test excluded from production is
//    always inside a file that w8-regression matches: it cannot fall in neither mode.
// Spec files are not edited; the split lives here and in ci.yml. To exclude one more test from production, add it
// HERE only (file = spec base name, tests = title fragments, regex source).
const EXPERIENCE_SPEC_FILES = /[\\/]experience[^\\/]*\.spec\.ts$/;
// Specs written for the phone profile only (touch, phone viewport): the desktop projects must not run them.
const MOBILE_ONLY_SPEC_FILES = /[\\/]mobile-drawer\.spec\.ts$/;
// YL-079: needs its own build, with the visit count and the speed measurement switched on (project `measurement-on`).
const MEASUREMENT_ON_SPEC_FILES = /[\\/]measurement-on\.spec\.ts$/;
// YL-104: needs a build with NEXT_PUBLIC_JOURNEY_PAGES=1 (project `journey-on`).
const JOURNEY_ON_SPEC_FILES = /[\\/]journey-[^\\/]*\.spec\.ts$/;
const FLAG_ON_ONLY_TESTS: ReadonlyArray<{ file: string; tests: readonly string[] }> = [
  { file: "a11y-keyboard-320", tests: ["the 3D scene is replaced by the static experience"] },
  {
    file: "accessibility",
    tests: [
      "visible control labels remain inside their accessible names",
      "3D homepage .* stage has no serious or critical violations",
      "reduced-motion homepage document has no serious",
    ],
  },
  { file: "consulting", tests: ["consulting flow at 1440px"] },
  {
    file: "home-doors",
    tests: ["strip sits after the journey, outside YulaExperience", "home opens without a card, the four doors are visible"],
  },
  {
    file: "home-scene-7",
    tests: ["live targets answer 200 and a click opens them", "Tab walks the five door links in reading order"],
  },
  {
    file: "home-scenes",
    tests: [
      "direct link /#scene-n lands on its scene",
      "reduced motion renders the same seven headings in the static journey",
      "a broken percent-escape neither throws",
      "no AudioContext is created or resumed",
    ],
  },
  {
    file: "mobile-static-default",
    tests: ["without WebGL the linear document is the fallback", "desktop keeps 3D as the default"],
  },
  { file: "start-in-steps", tests: ["3D opening: the first touch of a phone"] },
];

// Phone project (`mobile`): the production build (flag off), a Chromium phone profile, and a bounded set of the specs
// that mean something on a phone: navigation, core routes, forms, accessibility, responsive, all languages (incl. Arabic
// right-to-left, inside core-routes / a11y-all-routes / not-found-locales). Same flag-off grep as production, so a test
// that waits for the 3D scene can never land here. Specs that pin their own viewport (e.g. header-footer 1440 px,
// responsive) keep it: they are still valid, they just do not exercise the device profile.
// Spec files are not edited. A spec that assumes a desktop goes into MOBILE_DESKTOP_ONLY_TESTS (file = spec base name,
// tests = title fragments, regex source), each entry with its reason; a spec that fails because the SITE is wrong on a
// phone is a finding and must NOT be listed here.
const MOBILE_SPEC_FILES = [
  "a11y-all-routes",
  "a11y-keyboard-320",
  "accessibility",
  "contact",
  "contact-paths",
  "core-routes",
  "footer-trust-links",
  "form-no-js",
  "header-footer",
  "mobile-drawer",
  "mobile-navigation",
  "not-found-locales",
  "products-index",
  "quiet-surfaces",
  "responsive",
  "skip-link",
  "start",
  "support",
];
// Left out on purpose to keep the CI job near 10 minutes (measured 2026-12-22, first run 6.7 min of tests): static-contract
// (307 HTTP-level contract tests, nothing phone-specific; runs in `production`) and accessibility-statement (a static
// per-locale text page; same). Both still run in `production`.
const MOBILE_DESKTOP_ONLY_TESTS: ReadonlyArray<{ file: string; tests: readonly string[]; reason: string }> = [
  {
    file: "core-routes",
    tests: ["language switcher moves between TR and EN on the same page"],
    // Looks for the header combobox "Dil"; on a phone the header only has the "Menü" button and the language switcher
    // sits in the drawer, outside <header> (mobile-navigation.spec.ts exercises it there; confirmed 2026-12-22 by running the test alone on the phone profile).
    reason: "desktop header combobox, lives in the drawer on a phone",
  },
];

// The production grep as a function of the excluded files: `leads-open` (LEADS_ENABLED=1 build, flag off) reuses it but
// lets the `consulting` 1440 px tests run (their home check is mode-neutral, see consulting.spec.ts); w8-regression keeps
// its own copies of them.
const flagOnOnlyGrep = (skipFile?: string) =>
  new RegExp(
    FLAG_ON_ONLY_TESTS.filter(({ file }) => file !== skipFile)
      .flatMap(({ file, tests }) => tests.map((title) => `(?:^|[\\\\/\\s])${file}\\.spec\\.ts .*${title}`))
      .join("|"),
  );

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
    // Pin the browser's language to the site's default one. Without this, Chromium's host-OS locale leaks in, and a page
    // without a language in its address shows its line for another language (src/i18n/language-line.ts) on one machine
    // and not on the next. e2e/language-line.spec.ts sets other languages itself.
    locale: "en-US",
  },
  projects: [
    {
      name: "production",
      use: { ...devices["Desktop Chrome"] },
      testIgnore: [EXPERIENCE_SPEC_FILES, MOBILE_ONLY_SPEC_FILES, MEASUREMENT_ON_SPEC_FILES, JOURNEY_ON_SPEC_FILES],
      grepInvert: flagOnOnlyGrep(),
    },
    {
      // Phone run of the production build (CI job `mobile-e2e`): same build and flag as `production`, Pixel 7 profile
      // (touch, mobile viewport, mobile user agent); `use.locale` above still pins en-US.
      name: "mobile",
      use: { ...devices["Pixel 7"] },
      testMatch: MOBILE_SPEC_FILES.map((file) => new RegExp(`[\\\\/]${file}\\.spec\\.ts$`)),
      grepInvert: new RegExp(
        [
          flagOnOnlyGrep().source,
          ...MOBILE_DESKTOP_ONLY_TESTS.flatMap(({ file, tests }) => tests.map((title) => `(?:^|[\\\\/\\s])${file}\\.spec\\.ts .*${title}`)),
        ].join("|"),
      ),
    },
    {
      // Open form mode (CI job leads-open-e2e): flag-off build with LEADS_ENABLED=1; same as production, plus consulting 1440 px.
      name: "leads-open",
      use: { ...devices["Desktop Chrome"] },
      testIgnore: [EXPERIENCE_SPEC_FILES, MOBILE_ONLY_SPEC_FILES, MEASUREMENT_ON_SPEC_FILES, JOURNEY_ON_SPEC_FILES],
      grepInvert: flagOnOnlyGrep("consulting"),
    },
    {
      // CI job measurement-e2e: flag-off build with NEXT_PUBLIC_ATTRIBUTION_ENABLED=1 and NEXT_PUBLIC_FIELD_SPEED_ENABLED=1.
      name: "measurement-on",
      use: { ...devices["Desktop Chrome"] },
      testMatch: [MEASUREMENT_ON_SPEC_FILES],
    },
    {
      // Same CI job, second step: that build also has NEXT_PUBLIC_JOURNEY_PAGES=1.
      name: "journey-on",
      use: { ...devices["Desktop Chrome"] },
      testMatch: [JOURNEY_ON_SPEC_FILES],
    },
    {
      name: "w8-regression",
      use: { ...devices["Desktop Chrome"] },
      grepInvert: /@flag-off/,
      testMatch: [EXPERIENCE_SPEC_FILES, ...FLAG_ON_ONLY_TESTS.map(({ file }) => new RegExp(`[\\\\/]${file}\\.spec\\.ts$`))],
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
    // rewrites to localhost, which can turn next-intl's internal /en rewrite
    // into a local-only redirect loop (vercel/next.js#94745).
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
