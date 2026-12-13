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
 * Second check (WEB-180-F2): the WEB-180-A auditor's CLAIM check is wired in.
 * Any time-limited claim sentence / scope from the published registry found in
 * the built output (prerendered .html/.rsc/.body/.meta and static/**) fails
 * this guard, because a static build must not carry text that can expire after
 * the build. It reads whatever `.next` was built (the production build, flag
 * off); it does not know about the flag.
 *
 * No exceptions: one hit anywhere (page HTML, RSC, any client chunk) is red.
 *
 * Interface kept as before: run from the directory that holds `.next`
 * (the Netlify artifact-proof plugin spawns it with that cwd).
 */
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { auditClaims, buildNeedles } from "./quality/static-output-audit.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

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

const registryFile = path.join(REPO_ROOT, "public/portfolio-registry.json");
const needles = existsSync(registryFile)
  ? buildNeedles(JSON.parse(readFileSync(registryFile, "utf8")), path.join(REPO_ROOT, "messages"))
  : [];
if (needles.filter((n) => n.kind !== "figureWord").length === 0) {
  console.error("verify-render-mode: no claim text to search for (registry missing or empty); failing rather than passing vacuously.");
  process.exit(1);
}
const claimAudit = auditClaims(path.dirname(MANIFEST), needles, 100000);
const claimHits = claimAudit.hits.filter((h) => h.kind !== "figureWord");

if (claimHits.length > 0) {
  console.error(
    `verify-render-mode: time-limited claim text found in the static output (${claimHits.length} hits); a static build must carry none.`,
  );
  for (const h of claimHits.slice(0, 25)) console.error(`  ✗ ${h.file} · ${h.claimId} · ${h.kind} · ${h.langs.join("/")}`);
  process.exit(1);
}

console.log(`verify-render-mode: OK — ${routes.length} prerendered routes, 0 revalidate (full SSG), 0 claim hits.`);
