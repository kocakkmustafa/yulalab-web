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
//   `! Header` detaches a header added by an earlier-APPLIED rule only. Workers Static Assets
//   merges the rules of one path and applies them in path byte order, not file order
//   (wrangler 4.173.1 constructHeaders, read in the installed code 2026-12-16).
//
// Demo flags (LIFEOS_DEMO_ENABLED, OSTINATO_DEMO_ENABLED, BRAAVOLABS_DEMO_ENABLED,
// all "1" in production, not secrets) are NOT handled here; see
// docs/cloudflare-static-headers.md (they move to wrangler `vars` in YENI-17).

import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { WRAPPED_WORKER } from "./cloudflare-answer-rules.mjs";
import { makePrivatePages, PRIVATE_CALL, PRIVATE_FROM_FILE, PRIVATE_IMPORTS, writePrivatePages } from "./cloudflare-private-pages.mjs";
import { copyStaticAnswers, listStaticAnswers, staticAnswerRules } from "./cloudflare-static-answers.mjs";
import { heldBack, listRootAddresses } from "./cloudflare-root-address.mjs";
import { READY_DIR, ROOT_STATIC_PAGES, rootListProblems, rootPageProblems, withLanguageLinks } from "./cloudflare-root-pages.mjs";
import { listUnknownPages, namesOfBuild, UNKNOWN_FROM_FILE, writeUnknownPages } from "./cloudflare-unknown-address.mjs";
import { UNKNOWN_DIR } from "./cloudflare-unknown-answer.mjs";
import { DEFAULT_LOCALE, ENGLISH_PREFIX_STATUS, LOCALE_LABELS, SUPPORTED_LOCALES } from "../src/i18n/locales.ts";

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
 *   - the one negative-lookahead shape used for the CORP rule (WEB-236 / YENI-32):
 *     `/:path((?!(?:p1|p2)/|(?:f1|f2)$|dir/[^/]+/[^/]+$).*)` = every path except `/p1/...`,
 *     the exact files `/f1`, `/f2` and `/dir/<one>/<two>` -> `/*`, with `/p1/*`, `/f1` and
 *     `/dir/:slug/:file` (a Cloudflare placeholder is one segment, like `[^/]+`) as exclusions
 * Returns { entries: [{ pattern, locale? }], excluded?: [pattern] }.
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

  const except = source.match(
    /^\/:(\w+)\(\(\?!\(\?:([^()]+)\)\/\|\(\?:([^()]+)\)\$\|([a-z][a-z0-9-]*)\/\[\^\/\]\+\/\[\^\/\]\+\$\)\.\*\)$/,
  );
  if (except) {
    // `\.` is the only escape allowed; anything else regex-like is refused, never guessed.
    const literal = (v) => {
      // An unescaped `.` is "any character" in Next but a literal dot in Cloudflare: refuse it.
      if (/(^|[^\\])\./.test(v)) throw new Error(`unescaped "." in Next source pattern for Cloudflare: ${source}`);
      const out = v.replace(/\\\./g, ".");
      if (!/^[A-Za-z0-9_.-]+$/.test(out)) throw new Error(`unsupported Next source pattern for Cloudflare: ${source}`);
      return out;
    };
    const excluded = [
      ...except[2].split("|").map((p) => `/${literal(p)}/*`),
      ...except[3].split("|").map((f) => `/${literal(f)}`),
      `/${except[4]}/:slug/:file`,
    ];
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
      // excluded paths detach exactly those headers. Workers Static Assets applies the
      // matching rules ordered by the bytes of their path, not in file order (wrangler
      // constructHeaders, mode "workers-static-assets"), and `!` only removes what an
      // earlier-applied rule added: every exclusion must sort after `/*`.
      for (const pattern of excluded) {
        if (Buffer.compare(Buffer.from(pattern), Buffer.from("/*")) <= 0) {
          throw new Error(`_headers exclusion ${pattern} would apply before /*`);
        }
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

export const addPreviewNoindex = (headersFile) => addHeaderRules(headersFile, `/*\n  X-Robots-Tag: ${PREVIEW_ROBOTS_VALUE}\n`);

/** Puts rules at the end of a `_headers` text. */
export function addHeaderRules(headersFile, rules) {
  const out = `${headersFile}${rules}`;
  // Cloudflare does not reject a longer file: it applies the first 100 rules and skips the rest
  // silently, so the rule written last would be the one lost.
  const n = countHeaderRules(out);
  if (n > LIMITS.headerRules) throw new Error(`_headers has ${n} rules, limit ${LIMITS.headerRules}`);
  return out;
}

/** Number of rules (path lines) in a `_headers` text, counted as Cloudflare counts them (before merging). */
export function countHeaderRules(headersFile) {
  return headersFile.split("\n").filter((l) => l.startsWith("/")).length;
}

// YENI-17 static locales (Cloudflare preview only; `cf:build` passes `--static-pages`).
// The Free plan allows 10 ms CPU per Worker invocation, and the first request in a new
// isolate costs ~30-110 ms locally (lazy init of the Next middleware bundle). The pages are
// prerendered in all 14 languages, so their HTML is copied into the asset folder and Workers
// Static Assets answers them without invoking the Worker. English has no language in its address
// (YL-LANG): Next's en/privacy.html becomes privacy.html, en.html becomes index.html
// (wrangler.jsonc: html_handling "auto-trailing-slash", no run_worker_first).
// Not copied, so they keep reaching the Worker:
//   - the pages of a group that is switched off in cloudflare-root-address.mjs (none today);
//   - pages the middleware answers itself (links redirect) or that own a per-response nonce
//     policy (capability pages): STATIC_PAGE_WORKER_ONLY;
//   - any page a `_redirects` rule covers (that file is generated from next.config redirects()),
//     so a copied page can never shadow or race a redirect;
//   - pages whose prerender `.meta` is not a plain 200 (build-time redirect such as /en/studio),
//     or that have no `.meta`: see plainPrerender;
//   - internal files such as `_not-found.html`.
// Accepted loss on copied pages (founder, 2026-12-16): no NEXT_LOCALE cookie and no RSC soft
// navigation (a client fetch gets HTML and Next falls back to a full page load).
export const STATIC_PAGE_WORKER_ONLY = Object.freeze(["links", "data-request/verify", "motion/consent"]);

/** Cloudflare `_redirects` source patterns (`/a`, `/a/*`) from the generated file. */
export function redirectPatterns(redirectsFile) {
  return redirectsFile
    .split("\n")
    .filter((l) => l.trim() && !l.startsWith("#"))
    .map((l) => l.trim().split(/\s+/)[0]);
}

function coveredByRedirect(url, patterns) {
  return patterns.some((p) => (p.endsWith("/*") ? url.startsWith(p.slice(0, -1)) : url === p));
}

// Headers Next writes into the `.meta` of an ordinary prerendered page; none of them matters to a
// browser. Any other header, or any status, means the page answers differently from its HTML
// (a build-time `redirect()` is stored as status 307 + location, e.g. /en/studio), so it stays
// with the Worker, which replays the status and headers from the cache.
export const PLAIN_PRERENDER_HEADERS = Object.freeze(["x-next-cache-tags", "x-nextjs-prerender", "x-nextjs-stale-time"]);

/** True when the page's `.meta` exists and describes a plain 200 HTML page. */
export function plainPrerender(metaFile) {
  if (!existsSync(metaFile)) return false;
  const meta = JSON.parse(readFileSync(metaFile, "utf8"));
  if (meta.status !== undefined && meta.status !== 200) return false;
  return Object.keys(meta.headers ?? {}).every((k) => PLAIN_PRERENDER_HEADERS.includes(k.toLowerCase()));
}

/**
 * Prerendered pages to serve as static assets: [{ file: "de/privacy.html", source: "de/privacy.html", url: "/de/privacy" }],
 * and for the language without a prefix { file: "privacy.html", source: "en/privacy.html", url: "/privacy" }.
 * `leaveOut`: addresses without a language that stay with the Worker.
 * `appDir` is Next's `.next/server/app`. Throws if a locale's home page is missing (layout drift
 * would otherwise silently bring every request back to the Worker).
 */
export function listStaticPages(appDir, { locales, defaultLocale = DEFAULT_LOCALE, redirectsFile = "", leaveOut = /** @type {readonly string[]} */ ([]) }) {
  const patterns = redirectPatterns(redirectsFile);
  const files = [];
  const walk = (dir, rel) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(dir, e.name), r);
      else if (e.isFile() && e.name.endsWith(".html")) files.push(r);
    }
  };
  walk(appDir, "");
  const pages = [];
  for (const source of files.sort()) {
    const [locale, ...rest] = source.slice(0, -".html".length).split("/");
    if (!locales.includes(locale)) continue;
    const url = `/${[...(locale === defaultLocale ? [] : [locale]), ...rest].join("/")}`;
    const file = url === "/" ? "index.html" : `${url.slice(1)}.html`;
    if (rest.some((s) => s.startsWith("_") || s === "index")) continue;
    if (STATIC_PAGE_WORKER_ONLY.includes(rest.join("/"))) continue;
    if (leaveOut.includes(url) || coveredByRedirect(url, patterns)) continue;
    if (!plainPrerender(path.join(appDir, `${source.slice(0, -".html".length)}.meta`))) continue;
    pages.push({ file, source, url });
  }
  const missing = locales.filter((l) => !pages.some((p) => p.source === `${l}.html`));
  if (missing.length) throw new Error(`no prerendered home page for locale(s): ${missing.join(", ")} in ${appDir}`);
  return pages;
}

/**
 * YL-LANG: `/en/x` leads to `/x`, one rule per page that has a file, so the asset layer answers it in one step. Never a
 * pattern: `/en/*` to `/:splat` would send `/en//elsewhere.example` to another site. Every other spelling asks the Worker.
 * @param {string} redirectsFile
 * @param {{ source: string, url: string }[]} pages
 */
export function addEnglishPrefixRules(redirectsFile, pages, { status = ENGLISH_PREFIX_STATUS } = {}) {
  const rules = pages.filter((p) => /^en(\/|\.html$)/.test(p.source)).flatMap(({ url }) => {
    const from = `/en${url === "/" ? "" : url}`;
    return [`${from} ${url} ${status}`, `${from}/ ${url} ${status}`];
  });
  const lines = redirectsFile.trimEnd().split("\n");
  // Static rules before the ones with a pattern, as buildRedirectsFile() writes them.
  const at = lines.findIndex((l) => !l.startsWith("#") && l.split(" ")[0].includes("*"));
  lines.splice(at < 0 ? lines.length : at, 0, ...rules);
  const n = lines.filter((l) => l.startsWith("/") && !l.split(" ")[0].includes("*")).length;
  if (n > LIMITS.staticRedirects) throw new Error("too many static redirects");
  return `${lines.join("\n")}\n`;
}

/**
 * YL-032: the allowed root pages of this build, [{ file: "cdn-cgi/_yula_ready/privacy.html",
 * source: "en/privacy.html", url: "/privacy" }], and the other English pages it holds (`unlisted`, never copied there). Throws when the
 * list breaks a rule or a listed page is missing, not a plain 200 or not complete without script.
 * @param {string} appDir
 * @param {{ redirectsFile?: string, preview?: boolean, formsOpen?: boolean, allow?: Readonly<Record<string, string>> }} [options]
 */
export function listRootPages(appDir, { redirectsFile = "", preview = false, formsOpen = false, allow = ROOT_STATIC_PAGES } = {}) {
  const patterns = redirectPatterns(redirectsFile);
  const urls = Object.keys(allow);
  const problems = rootListProblems(urls, (url) => coveredByRedirect(url, patterns));
  const pages = urls.map((url) => ({ file: `${READY_DIR}${url}.html`, source: `${DEFAULT_LOCALE}${url}.html`, url }));
  if (!problems.length) {
    for (const { source, url } of pages) {
      const html = path.join(appDir, source);
      if (!existsSync(html)) problems.push(`${url}: the build has no such page`);
      else if (!plainPrerender(html.replace(/\.html$/, ".meta"))) problems.push(`${url}: not a plain 200 page`);
      else problems.push(...rootPageProblems(readFileSync(html, "utf8"), url, { contact: allow[url], preview, formsOpen }));
    }
  }
  if (problems.length) throw new Error(`ready pages refused:\n  ${problems.join("\n  ")}`);
  const built = readdirSync(path.join(appDir, DEFAULT_LOCALE), { recursive: true }).filter((f) => f.endsWith(".html"));
  return { pages, unlisted: built.map((f) => `/${f.slice(0, -".html".length)}`).filter((u) => !urls.includes(u)).sort() };
}

/**
 * YL-032 slice b: write the ready files into READY_DIR. Every language link in them must lead
 * to one of `pages` (the copied pages of the other languages), so that it works without the Worker.
 * @param {string} appDir
 * @param {string} out
 * @param {{ file: string, source: string, url: string }[]} ready
 * @param {{ url: string }[]} pages
 * @param {Record<string, string>} names
 */
export function writeReadyFiles(appDir, out, ready, pages, names) {
  const have = new Set(pages.map((p) => p.url));
  const dead = ready.flatMap(({ url }) => Object.keys(names).filter((l) => l !== DEFAULT_LOCALE).map((l) => `/${l}${url}`)).filter((u) => !have.has(u));
  if (dead.length) throw new Error(`no ready page behind the language links: ${dead.slice(0, 5).join(", ")}`);
  for (const { file, source, url } of ready) {
    const dest = path.join(out, file);
    mkdirSync(path.dirname(dest), { recursive: true });
    writeFileSync(dest, withLanguageLinks(readFileSync(path.join(appDir, source), "utf8"), url, names), { flag: "wx" });
  }
}

/** Copy the pages into the asset folder; never overwrites an existing asset. */
export function copyStaticPages(appDir, out, pages) {
  for (const { file } of pages) {
    const dest = path.join(out, file);
    if (existsSync(dest)) throw new Error(`static page would overwrite an existing asset: ${file}`);
  }
  for (const { file, source } of pages) {
    const dest = path.join(out, file);
    mkdirSync(path.dirname(dest), { recursive: true });
    copyFileSync(path.join(appDir, source), dest);
  }
  return pages.length;
}

/**
 * YL-102: throws when a ready page holds a <style> element the content security rule would stop, for example
 * when the 3D opening was on for the build but not for this step, or when an update of Next changed one.
 */
export function assertStylesAllowed(appDir, pages, policy) {
  const allowed = policy.split("; ").find((d) => d.startsWith("style-src-elem ")) ?? "";
  if (allowed.includes("'unsafe-inline'")) return;
  for (const { source, url } of pages) {
    for (const [, css] of readFileSync(path.join(appDir, source), "utf8").matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)) {
      if (!allowed.includes(`'sha256-${createHash("sha256").update(css).digest("base64")}'`)) {
        throw new Error(`${url} holds a <style> element that next.config.mjs contentSecurityPolicy() stops: ${css.trim().slice(0, 60)}`);
      }
    }
  }
}

// After the copy, the asset folder (outside OpenNext's own `cdn-cgi/` cache) may hold no other
// `.html` file (html_handling would give it an alias) and nothing at a path that must reach the
// Worker: run_worker_first is gone, so an asset there would answer instead of the Worker.
const WORKER_ONLY_ASSET = /^(api(\/|$)|([^/]+\/)?(data-request\/verify|motion\/consent|links)(\.|\/|$))/;

/** Throws when the asset folder holds an unexpected `.html` file or a Worker-only path. */
export function assertAssetFolder(out, pages) {
  const expected = new Set(pages.map((p) => p.file));
  const bad = [];
  const walk = (dir, rel) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (!rel && e.name === "cdn-cgi") continue;
      if (WORKER_ONLY_ASSET.test(r)) bad.push(r);
      else if (e.isDirectory()) walk(path.join(dir, e.name), r);
      else if (/\.html?$/i.test(e.name) && !expected.has(r)) bad.push(r);
    }
  };
  walk(out, "");
  if (bad.length) throw new Error(`asset folder holds paths that must reach the Worker or unexpected HTML: ${bad.slice(0, 10).join(", ")}`);
}

// YL-033: `_headers` does not reach the Worker's own answers, and OpenNext gives some of them without the
// headers of next.config.mjs or with a cache time that shares one visitor's language. The generated
// Worker moves to site-worker.js; worker.js keeps its name (profiles, guards) and adds the rules.

/** The headers next.config.mjs gives to every address, as one object. */
export function siteWideHeaders(headerEntries, { preview = false } = {}) {
  const all = headerEntries.filter((e) => translateSource(e.source).entries.some(({ pattern }) => pattern === "/*")).flatMap((e) => e.headers);
  return Object.fromEntries([...all, ...(preview ? [{ key: "X-Robots-Tag", value: PREVIEW_ROBOTS_VALUE }] : [])].map(({ key, value }) => [key, value]));
}

/** Puts the answer rules around the Worker OpenNext generated in `dir`; a second run only renews them. `privatePages`: YL-092. */
export function wrapWorker(dir, security, { privatePages = false } = {}) {
  const [worker, site] = ["worker.js", "site-worker.js"].map((f) => path.join(dir, f));
  if (!readFileSync(worker, "utf8").startsWith(WRAPPED_WORKER)) renameSync(worker, site);
  copyFileSync(new URL("./cloudflare-answer-rules.mjs", import.meta.url), path.join(dir, "answer-rules.mjs"));
  writeFileSync(worker, `${WRAPPED_WORKER}
import site from "./site-worker.js";
import { withAnswerRules } from "./answer-rules.mjs";
${privatePages ? PRIVATE_IMPORTS : ""}export * from "./site-worker.js";
export default withAnswerRules(site, ${JSON.stringify(security, null, 2)}${privatePages ? `, ${PRIVATE_CALL}` : ""});
`);
}

export async function loadConfig() {
  const config = (await import("../next.config.mjs")).default;
  return { headers: await config.headers(), redirects: await config.redirects() };
}

export async function generate() {
  const { headers, redirects } = await loadConfig();
  return { headersFile: buildHeadersFile(headers), redirectsFile: buildRedirectsFile(redirects), headers };
}

async function main() {
  // next.config.mjs adds 'unsafe-eval' to the CSP only when NODE_ENV is
  // "development". A production artifact must never get it.
  process.env.NODE_ENV = "production";
  const argv = process.argv.slice(2);
  const usage = "usage: node scripts/cloudflare-static-config.mjs [--out <dir>] [--preview] [--static-pages <next-app-dir> [--root-pages]]";
  const i = argv.indexOf("--out");
  if (i >= 0 && (argv[i + 1] === undefined || argv[i + 1].startsWith("--"))) {
    console.error(`${usage}\n--out needs a directory value`);
    process.exit(2);
  }
  const j = argv.indexOf("--static-pages");
  if (j >= 0 && (argv[j + 1] === undefined || argv[j + 1].startsWith("--"))) {
    console.error(`${usage}\n--static-pages needs a directory value`);
    process.exit(2);
  }
  if (argv.includes("--root-pages") && j < 0) {
    console.error(`${usage}\n--root-pages needs --static-pages`);
    process.exit(2);
  }
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const out = path.resolve(i >= 0 ? argv[i + 1] : path.join(root, "dist", "cloudflare"));
  const generated = await generate();
  const appDir = j >= 0 ? path.resolve(argv[j + 1]) : null;
  const pages = appDir ? listStaticPages(appDir, { locales: [...SUPPORTED_LOCALES], redirectsFile: generated.redirectsFile, leaveOut: heldBack() }) : [];
  const redirectsFile = addEnglishPrefixRules(generated.redirectsFile, pages);
  const answers = appDir ? listStaticAnswers(appDir) : [];
  const withAnswers = addHeaderRules(generated.headersFile, staticAnswerRules(answers));
  const headersFile = argv.includes("--preview") ? addPreviewNoindex(withAnswers) : withAnswers;
  mkdirSync(out, { recursive: true });
  writeFileSync(path.join(out, "_headers"), headersFile);
  writeFileSync(path.join(out, "_redirects"), redirectsFile);
  console.log(`wrote ${path.join(out, "_headers")} and ${path.join(out, "_redirects")}`);
  if (appDir) {
    // The same setting the pages were just built with (src/server/lead-surface.ts).
    const pageRules = { preview: argv.includes("--preview"), formsOpen: process.env.LEADS_ENABLED === "1" };
    const ready = listRootPages(appDir, { redirectsFile, ...pageRules });
    const copyReady = argv.includes("--root-pages");
    const own = listRootAddresses(appDir, { pages, isPlain: plainPrerender, ...pageRules });
    const unknown = UNKNOWN_FROM_FILE[pageRules.preview ? "preview" : "production"] ? listUnknownPages(appDir, SUPPORTED_LOCALES) : [];
    const checked = [...pages, ...unknown.map((p) => ({ url: `/${p.locale}, not found`, source: path.relative(appDir, p.source) }))];
    assertStylesAllowed(appDir, checked, siteWideHeaders(generated.headers)["Content-Security-Policy"]);
    copyStaticPages(appDir, out, pages);
    copyStaticAnswers(answers, out);
    if (copyReady) writeReadyFiles(appDir, out, ready.pages, pages, LOCALE_LABELS);
    assertAssetFolder(out, pages);
    // Only OpenNext's own output folder has a Worker beside the assets; the deploy guards refuse a bare one.
    if (existsSync(path.join(out, "../worker.js"))) {
      const privatePages = PRIVATE_FROM_FILE[argv.includes("--preview") ? "preview" : "production"];
      if (privatePages) writePrivatePages(path.dirname(out), out, await makePrivatePages(SUPPORTED_LOCALES), SUPPORTED_LOCALES);
      wrapWorker(path.dirname(out), siteWideHeaders(generated.headers, { preview: argv.includes("--preview") }), { privatePages });
      if (unknown.length) writeUnknownPages(path.dirname(out), out, unknown, namesOfBuild(path.resolve(appDir, "../..")));
      console.log(`private pages from a ready file (YL-092): ${privatePages ? "yes" : "no, switch off"}`);
    }
    console.log(`copied ${pages.length} prerendered pages of ${SUPPORTED_LOCALES.length} languages into ${out}`);
    console.log(`ready answers without the Worker: ${answers.map((a) => a.url).join(" ")}`);
    console.log(`root pages: ${ready.pages.length} on the list are complete, ${copyReady ? `ready in ${READY_DIR}` : "NOT copied (switch off)"}; not on the list: ${ready.unlisted.join(" ")}`);
    console.log(`root pages read closely (YL-039): ${own.map((p) => p.url).join(" ") || "none, switch off"}`);
    console.log(`not-found pages for unknown addresses (YL-091): ${unknown.length ? `${unknown.length} ready in ${UNKNOWN_DIR}` : "none, switch off"}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
