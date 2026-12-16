// WEB-179: Cloudflare static `_headers` and `_redirects` from the single source
// of truth, `next.config.mjs` (`headers()` and `redirects()`).
//
// Why: on a static asset deployment `next.config.mjs` headers()/redirects() do
// not run; Cloudflare reads `_headers` and `_redirects` from the asset folder.
// No second hand-kept copy of the headers exists: this script derives them.
//
// Output goes to `dist/cloudflare/` (git-ignored, never `public/` and never a
// folder Netlify publishes: Netlify applies `_headers`/`_redirects` itself, so
// putting them there would change live behaviour). Run:
//   node scripts/cloudflare-static-config.mjs [--out <dir>]
//
// Limits (checked, official docs, 2026-12-12):
//   _headers   : max 100 rules, 2000 characters per line
//                (developers.cloudflare.com/workers/static-assets/headers/)
//   _redirects : max 2000 static + 100 dynamic, 1000 characters per rule,
//                codes 301/302/303/307/308, `*` splat and `:name` placeholders,
//                no regex (developers.cloudflare.com/workers/static-assets/redirects/)
//   `! Header` detaches a header added by an EARLIER rule only (file order).
//
// Demo flags (LIFEOS_DEMO_ENABLED, OSTINATO_DEMO_ENABLED, BRAAVOLABS_DEMO_ENABLED,
// all "1" in production, not secrets) are NOT handled here; see
// docs/cloudflare-static-headers.md (they move to wrangler `vars` in YENI-17).

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const LIMITS = Object.freeze({
  headerRules: 100,
  headerLine: 2000,
  staticRedirects: 2000,
  dynamicRedirects: 100,
  redirectLine: 1000,
});

const REDIRECT_CODES = { permanent: 308, temporary: 307 };

/**
 * Translate one Next.js `source` into Cloudflare patterns.
 * Supported shapes only (anything else throws, never guessed):
 *   - static path
 *   - `:name(a|b|c)` literal alternation, expanded to one entry per value
 *   - trailing `/:name*` (zero or more segments) -> `prefix` and `prefix/*`
 *   - the one negative-lookahead shape used for the CSP/Referrer-Policy rule
 * Returns { entries: [{ pattern, locale? }], lookahead?: { prefixes, paths } }.
 */
export function translateSource(source) {
  const look = source.match(
    /^\/:(\w+)\(\(\?!\(\?:\(\?:([^()]+)\)\/\)\?\(\?:([^()]+)\)\/\?\$\)\.\*\)$/,
  );
  if (look) {
    const locales = look[2].split("|");
    const paths = look[3].split("|");
    const excluded = [];
    for (const p of paths) {
      for (const prefix of ["", ...locales.map((l) => `/${l}`)]) {
        excluded.push(`${prefix}/${p}`, `${prefix}/${p}/`);
      }
    }
    return { entries: [{ pattern: "/*" }], excluded };
  }

  let rest = source;
  let alternation = null;
  const alt = rest.match(/:(\w+)\(([A-Za-z0-9_\-|]+)\)/);
  if (alt) {
    alternation = { name: alt[1], values: alt[2].split("|") };
    rest = rest.replace(alt[0], `\u0000`);
  }
  let splat = false;
  const tail = rest.match(/^(.*)\/:(\w+)\*$/);
  if (tail) {
    splat = true;
    rest = tail[1];
  }
  const probe = rest.replace(/\u0000/g, "");
  if (/[:*(){}?+\\|\[\]^$]/.test(probe)) {
    throw new Error(`unsupported Next source pattern for Cloudflare: ${source}`);
  }
  const bases = alternation
    ? alternation.values.map((v) => ({ base: rest.replace(/\u0000/g, v), locale: v }))
    : [{ base: rest, locale: undefined }];
  const entries = [];
  for (const { base, locale } of bases) {
    if (splat) {
      if (base !== "") entries.push({ pattern: base, locale });
      entries.push({ pattern: `${base}/*`, locale });
    } else {
      entries.push({ pattern: base, locale });
    }
  }
  return { entries, alternation, splat };
}

/**
 * `_headers` / `_redirects` cannot express `has`, `missing`, `locale: false` or
 * `basePath: false`. Dropping them silently would widen a rule, so stop.
 */
function assertNoUnsupportedFields(entry, kind) {
  for (const field of ["has", "missing"]) {
    if (entry[field] !== undefined) {
      throw new Error(`${kind} entry uses unsupported \`${field}\` (Cloudflare cannot express it): ${entry.source}`);
    }
  }
  for (const field of ["locale", "basePath"]) {
    if (entry[field] === false) {
      throw new Error(`${kind} entry uses unsupported \`${field}: false\` (Cloudflare cannot express it): ${entry.source}`);
    }
  }
}

function assertHeaderValue(key, value) {
  if (/[\r\n]/.test(key) || /[\r\n]/.test(value)) {
    throw new Error(`header ${key} contains a line break`);
  }
  if (/:splat\b/.test(value)) {
    throw new Error(`header ${key} value contains a Cloudflare placeholder token`);
  }
}

/** Build the `_headers` text from the result of next.config `headers()`. */
export function buildHeadersFile(headerEntries) {
  const rules = [];
  for (const entry of headerEntries) {
    assertNoUnsupportedFields(entry, "headers()");
    const { entries, excluded } = translateSource(entry.source);
    for (const { pattern } of entries) {
      for (const { key, value } of entry.headers) assertHeaderValue(key, value);
      rules.push({ pattern, lines: entry.headers.map(({ key, value }) => `${key}: ${value}`) });
    }
    if (excluded) {
      // Cloudflare has no negation: the rule above applies everywhere, then the
      // excluded paths detach exactly those headers (file order matters).
      for (const pattern of excluded) {
        rules.push({ pattern, lines: entry.headers.map(({ key }) => `! ${key}`) });
      }
    }
  }
  if (rules.length > LIMITS.headerRules) {
    throw new Error(`_headers has ${rules.length} rules, limit ${LIMITS.headerRules}`);
  }
  const out = [
    "# Generated by scripts/cloudflare-static-config.mjs from next.config.mjs headers(). Do not edit.",
  ];
  for (const { pattern, lines } of rules) {
    out.push(pattern);
    for (const l of lines) {
      const line = `  ${l}`;
      if (line.length > LIMITS.headerLine) {
        throw new Error(`_headers line over ${LIMITS.headerLine} characters: ${l.slice(0, 40)}`);
      }
      out.push(line);
    }
  }
  return `${out.join("\n")}\n`;
}

/** Build the `_redirects` text from the result of next.config `redirects()`. */
export function buildRedirectsFile(redirectEntries) {
  const statics = [];
  const dynamics = [];
  for (const r of redirectEntries) {
    assertNoUnsupportedFields(r, "redirects()");
    const code = r.statusCode ?? (r.permanent ? REDIRECT_CODES.permanent : REDIRECT_CODES.temporary);
    if (![307, 308].includes(code)) throw new Error(`unexpected redirect code ${code}`);
    const { entries, alternation } = translateSource(r.source);
    for (const { pattern, locale } of entries) {
      let destination = r.destination;
      if (alternation) destination = destination.replaceAll(`:${alternation.name}`, locale);
      // only the URL scheme colon may remain
      if (/:[A-Za-z]/.test(destination.replace(/^https?:\/\//, ""))) {
        throw new Error(`destination keeps an unresolved placeholder: ${destination}`);
      }
      const line = `${pattern} ${destination} ${code}`;
      if (line.length > LIMITS.redirectLine) throw new Error(`_redirects line too long: ${pattern}`);
      (pattern.includes("*") ? dynamics : statics).push(line);
    }
  }
  if (statics.length > LIMITS.staticRedirects) throw new Error("too many static redirects");
  if (dynamics.length > LIMITS.dynamicRedirects) throw new Error("too many dynamic redirects");
  const out = [
    "# Generated by scripts/cloudflare-static-config.mjs from next.config.mjs redirects(). Do not edit.",
    ...statics,
    ...dynamics,
  ];
  return `${out.join("\n")}\n`;
}

// YENI-17: a workers.dev preview address is public. With `--preview` every
// response of the asset folder carries `X-Robots-Tag: noindex, nofollow`.
// Only `cf:build` in package.json passes the switch; the default output (and
// Netlify, which never runs this script) has no such header.
export const PREVIEW_ROBOTS_VALUE = "noindex, nofollow";

export function addPreviewNoindex(headersFile) {
  return `${headersFile}/*\n  X-Robots-Tag: ${PREVIEW_ROBOTS_VALUE}\n`;
}

export async function loadConfig() {
  const config = (await import("../next.config.mjs")).default;
  return { headers: await config.headers(), redirects: await config.redirects() };
}

export async function generate() {
  const { headers, redirects } = await loadConfig();
  return { headersFile: buildHeadersFile(headers), redirectsFile: buildRedirectsFile(redirects) };
}

async function main() {
  // next.config.mjs adds 'unsafe-eval' to the CSP only when NODE_ENV is
  // "development". A production artifact must never get it.
  process.env.NODE_ENV = "production";
  const argv = process.argv.slice(2);
  const i = argv.indexOf("--out");
  if (i >= 0 && (argv[i + 1] === undefined || argv[i + 1].startsWith("--"))) {
    console.error("usage: node scripts/cloudflare-static-config.mjs [--out <dir>] [--preview]\n--out needs a directory value");
    process.exit(2);
  }
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const out = path.resolve(i >= 0 ? argv[i + 1] : path.join(root, "dist", "cloudflare"));
  const generated = await generate();
  const { redirectsFile } = generated;
  const headersFile = argv.includes("--preview") ? addPreviewNoindex(generated.headersFile) : generated.headersFile;
  mkdirSync(out, { recursive: true });
  writeFileSync(path.join(out, "_headers"), headersFile);
  writeFileSync(path.join(out, "_redirects"), redirectsFile);
  console.log(`wrote ${path.join(out, "_headers")} and ${path.join(out, "_redirects")}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
