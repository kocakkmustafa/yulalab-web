import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import path from "node:path";

export default defineConfig({
  // Component tests are .tsx. An esbuild jsx option is not enough here:
  // tsconfig.json sets `jsx: "preserve"` (Next.js compiles JSX itself), vite
  // honours that, and the file reaches import-analysis as raw JSX.
  plugins: [react()],
  test: {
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
    // unit step); plain `pnpm test` is unchanged. src/components/experience is
    // measured by the separate flag-on w8-regression job (its tests are excluded
    // from the flag-off unit run), so it is left out of this floor, not lowered.
    coverage: {
      provider: "v8",
      reporter: ["text-summary", "json-summary"],
      exclude: ["src/components/experience/**"],
      thresholds: { lines: 79, branches: 70 },
    },
  },
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
    },
  },
});
