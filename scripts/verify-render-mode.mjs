#!/usr/bin/env node
/**
 * Post-build assertion: NO prerendered route may use ISR (WEB-180-F).
 *
 * The site is fully static (SSG). Nothing time-derived is printed into the
 * HTML (WEB-180-B), so no route needs `revalidate`; a regenerating route would
 * only add a render path, function invocations and a clock read that the
 * static contract forbids. Every entry of `.next/prerender-manifest.json`
 * `routes` must therefore carry `initialRevalidateSeconds: false`.
 *
 * Interface kept as before: run from the directory that holds `.next`
 * (the Netlify artifact-proof plugin spawns it with that cwd).
 */
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";

const MANIFEST = path.resolve(process.cwd(), ".next/prerender-manifest.json");

if (!existsSync(MANIFEST)) {
  console.error("verify-render-mode: no .next/prerender-manifest.json — run `pnpm build` first.");
  process.exit(1);
}

const manifest = JSON.parse(readFileSync(MANIFEST, "utf8"));
const routes = Object.entries(manifest.routes ?? {});

if (routes.length === 0) {
  console.error(
    "verify-render-mode: the manifest lists no prerendered routes. " +
      "Either the manifest shape changed or nothing was prerendered — both need a look, " +
      "so this fails rather than passing vacuously.",
  );
  process.exit(1);
}

const isr = routes.filter(([, cfg]) => cfg.initialRevalidateSeconds !== false);

if (isr.length > 0) {
  console.error("verify-render-mode: ISR is not allowed; these routes regenerate.");
  for (const [route, cfg] of isr) {
    console.error(`  ✗ ${route} → initialRevalidateSeconds = ${JSON.stringify(cfg.initialRevalidateSeconds)}`);
  }
  process.exit(1);
}

console.log(`verify-render-mode: OK — ${routes.length} prerendered routes, 0 revalidate (full SSG).`);
