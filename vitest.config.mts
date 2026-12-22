import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import path from "node:path";

export default defineConfig({
  // Component tests are .tsx. An esbuild jsx option is not enough here:
  // tsconfig.json sets `jsx: "preserve"` (Next.js compiles JSX itself), vite
  // honours that, and the file reaches import-analysis as raw JSX.
  plugins: [react()],
  test: {
    // YL-018e: next-intl's navigation imports `next/navigation` without an extension, which node cannot resolve from
    // the externalized package; inlining it lets a test render the real i18n `Link` (tests/stella-content-link.test.tsx).
    server: { deps: { inline: ["next-intl"] } },
    environment: "node",
    // Node 25+ exposes its own storage globals. Keep jsdom's per-origin
    // Storage in browser suites instead of the host's file-backed storage.
    execArgv: process.allowedNodeEnvironmentFlags.has("--no-experimental-webstorage")
      ? ["--no-experimental-webstorage"]
      : [],
    include: ["tests/**/*.test.ts", "tests/**/*.test.tsx"],
    // DB fixtures use separate schemas but share PostgreSQL catalogs. A
    // different suite's DROP can race migration constraint introspection.
    // Serialize files; explicit concurrent clients inside the security and
    // admission tests still exercise the real locking/race boundaries.
    fileParallelism: false,
    // Coverage floor (WEB-075). It applies only when `--coverage` is passed (CI
    // unit step); plain `pnpm test` is unchanged. All application source under
    // src and the scheduled-job code under netlify count, so an untested file
    // is counted as 0%.
    coverage: {
      provider: "v8",
      reporter: ["text-summary", "json-summary"],
      include: ["src/**/*.{ts,tsx}", "netlify/**/*.ts"],
      // Type declarations hold no runtime code.
      exclude: ["**/*.d.ts"],
      // Today's honest level minus 1 point margin, rounded down. Measured with
      // the CI unit command and a local Postgres (src and netlify counted) on
      // main a8bd934e plus WEB-075 slice 8: lines 73.14, branches 71.08
      // (before the slice: 72.56 / 70.67). A run without a database measures
      // lower. Target lines 79 / branches 70,
      // WEB-075 remainder; raise the floor after each gain.
      // YL-018a (loading and low-power tests of the experience area): without a
      // database 70.82 / 68.12 -> 75.47 / 73.18 (+4.65 / +5.06); the floor is
      // that measured value rounded down (CI, with a database, measures higher).
      // YL-018b (scene transitions, navigation and focus tests), on main d1b217cd
      // without a database: 75.31 / 72.82 -> 77.91 / 76.71; floor = measured, rounded down.
      // YL-018c (recovery and behaviour tests of the experience area, tests only, nothing excluded), on branch
      // claude/yl-018b without a database, same measuring: 77.91 / 76.71 -> 91.50 / 84.19 (the experience directory
      // 53.5 % -> 88.3 % lines); floor = measured, rounded down.
      thresholds: { lines: 91, branches: 84 },
    },
  },
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
    },
  },
});
