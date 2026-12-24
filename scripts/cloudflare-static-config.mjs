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
import { listTurkishAddresses, writeTurkishAddresses } from "./cloudflare-turkish-address.mjs";
import { READY_DIR, TURKISH_STATIC_PAGES, turkishListProblems, turkishPageProblems, withLanguageLinks } from "./cloudflare-turkish-pages.mjs";
import { listUnknownPages, UNKNOWN_FROM_FILE, writeUnknownPages } from "./cloudflare-unknown-address.mjs";
import { UNKNOWN_DIR } from "./cloudflare-unknown-answer.mjs";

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
// isolate costs ~30-110 ms locally (lazy init of the Next middleware bundle). Pages of the
// 13 prefixed locales (/en, /de/projects/...) are prerendered, so their HTML is copied into
// the asset folder and Workers Static Assets answers them without invoking the Worker
// (wrangler.jsonc: html_handling "auto-trailing-slash", no run_worker_first).
// Not copied, so they keep reaching the Worker:
//   - Turkish (default locale, unprefixed): `/` and unprefixed paths need next-intl language
//     negotiation and the NEXT_LOCALE cookie (YL-032: a checked allow list exists, see
//     cloudflare-turkish-pages.mjs; `--turkish-pages`, passed by both builds, writes it to READY_DIR;
//     YL-039: at their own address only behind the switch of cloudflare-turkish-address.mjs);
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
 * Prerendered pages to serve as static assets: [{ file: "en/projects/lifeos.html", url: "/en/projects/lifeos" }].
 * `appDir` is Next's `.next/server/app`. Throws if a locale's home page is missing (layout drift
 * would otherwise silently bring every request back to the Worker).
 */
export function listStaticPages(appDir, { locales, defaultLocale = "tr", redirectsFile = "" }) {
  const staticLocales = locales.filter((l) => l !== defaultLocale);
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
  for (const file of files.sort()) {
    const url = `/${file.slice(0, -".html".length)}`;
    const [locale, ...rest] = url.slice(1).split("/");
    if (!staticLocales.includes(locale)) continue;
    if (rest.some((s) => s.startsWith("_") || s === "index")) continue;
    if (STATIC_PAGE_WORKER_ONLY.includes(rest.join("/"))) continue;
    if (coveredByRedirect(url, patterns)) continue;
    if (!plainPrerender(path.join(appDir, `${file.slice(0, -".html".length)}.meta`))) continue;
    pages.push({ file, url });
  }
  const missing = staticLocales.filter((l) => !pages.some((p) => p.url === `/${l}`));
  if (missing.length) throw new Error(`no prerendered home page for locale(s): ${missing.join(", ")} in ${appDir}`);
  return pages;
}

/**
 * YL-032: the allowed Turkish pages of this build, [{ file: "cdn-cgi/_yula_ready/privacy.html",
 * source: "tr/privacy.html", url: "/privacy" }], and the other Turkish pages it holds (`unlisted`, never copied). Throws when the
 * list breaks a rule or a listed page is missing, not a plain 200 or not complete without script.
 * @param {string} appDir
 * @param {{ redirectsFile?: string, preview?: boolean, formsOpen?: boolean, allow?: Readonly<Record<string, string>> }} [options]
 */
export function listTurkishPages(appDir, { redirectsFile = "", preview = false, formsOpen = false, allow = TURKISH_STATIC_PAGES } = {}) {
  const patterns = redirectPatterns(redirectsFile);
  const urls = Object.keys(allow);
  const problems = turkishListProblems(urls, (url) => coveredByRedirect(url, patterns));
  const pages = urls.map((url) => ({ file: `${READY_DIR}${url}.html`, source: `tr${url}.html`, url }));
  if (!problems.length) {
    for (const { source, url } of pages) {
      const html = path.join(appDir, source);
      if (!existsSync(html)) problems.push(`${url}: the build has no such page`);
      else if (!plainPrerender(html.replace(/\.html$/, ".meta"))) problems.push(`${url}: not a plain 200 page`);
      else problems.push(...turkishPageProblems(readFileSync(html, "utf8"), url, { contact: allow[url], preview, formsOpen }));
    }
  }
  if (problems.length) throw new Error(`Turkish ready pages refused:\n  ${problems.join("\n  ")}`);
  const built = readdirSync(path.join(appDir, "tr"), { recursive: true }).filter((f) => f.endsWith(".html"));
  return { pages, unlisted: built.map((f) => `/${f.slice(0, -".html".length)}`).filter((u) => !urls.includes(u)).sort() };
}

/**
 * YL-032 slice b: write the ready Turkish files into READY_DIR. Every language link in them must lead
 * to one of `pages` (the copied pages of the other languages), so that it works without the Worker.
 * @param {string} appDir
 * @param {string} out
 * @param {{ file: string, source: string, url: string }[]} turkish
 * @param {{ url: string }[]} pages
 * @param {Record<string, string>} names
 */
export function writeReadyFiles(appDir, out, turkish, pages, names) {
  const have = new Set(pages.map((p) => p.url));
  const dead = turkish.flatMap(({ url }) => Object.keys(names).filter((l) => l !== "tr").map((l) => `/${l}${url}`)).filter((u) => !have.has(u));
  if (dead.length) throw new Error(`no ready page behind the language links: ${dead.slice(0, 5).join(", ")}`);
  for (const { file, source, url } of turkish) {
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
  for (const { file } of pages) {
    const dest = path.join(out, file);
    mkdirSync(path.dirname(dest), { recursive: true });
    copyFileSync(path.join(appDir, file), dest);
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
  for (const { file, url } of pages) {
    for (const [, css] of readFileSync(path.join(appDir, file), "utf8").matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)) {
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
  const usage = "usage: node scripts/cloudflare-static-config.mjs [--out <dir>] [--preview] [--static-pages <next-app-dir> [--turkish-pages]]";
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
  if (argv.includes("--turkish-pages") && j < 0) {
    console.error(`${usage}\n--turkish-pages needs --static-pages`);
    process.exit(2);
  }
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const out = path.resolve(i >= 0 ? argv[i + 1] : path.join(root, "dist", "cloudflare"));
  const generated = await generate();
  const { redirectsFile } = generated;
  const answers = j >= 0 ? listStaticAnswers(path.resolve(argv[j + 1])) : [];
  const withAnswers = addHeaderRules(generated.headersFile, staticAnswerRules(answers));
  const headersFile = argv.includes("--preview") ? addPreviewNoindex(withAnswers) : withAnswers;
  mkdirSync(out, { recursive: true });
  writeFileSync(path.join(out, "_headers"), headersFile);
  writeFileSync(path.join(out, "_redirects"), redirectsFile);
  console.log(`wrote ${path.join(out, "_headers")} and ${path.join(out, "_redirects")}`);
  if (j >= 0) {
    const appDir = path.resolve(argv[j + 1]);
    const { LOCALE_LABELS, SUPPORTED_LOCALES } = await import("../src/i18n/locales.ts");
    const pages = listStaticPages(appDir, { locales: [...SUPPORTED_LOCALES], redirectsFile });
    // The same setting the pages were just built with (src/server/lead-surface.ts).
    const pageRules = { preview: argv.includes("--preview"), formsOpen: process.env.LEADS_ENABLED === "1" };
    const turkish = listTurkishPages(appDir, { redirectsFile, ...pageRules });
    const copyTurkish = argv.includes("--turkish-pages");
    const own = listTurkishAddresses(appDir, { pages, isPlain: plainPrerender, ...pageRules });
    const unknown = UNKNOWN_FROM_FILE[pageRules.preview ? "preview" : "production"] ? listUnknownPages(appDir, SUPPORTED_LOCALES) : [];
    const checked = [...pages, ...own.map((p) => ({ ...p, file: p.source })), ...unknown.map((p) => ({ url: `/${p.locale}, not found`, file: path.relative(appDir, p.source) }))];
    assertStylesAllowed(appDir, checked, siteWideHeaders(generated.headers)["Content-Security-Policy"]);
    copyStaticPages(appDir, out, pages);
    copyStaticAnswers(answers, out);
    if (copyTurkish) writeReadyFiles(appDir, out, turkish.pages, pages, LOCALE_LABELS);
    writeTurkishAddresses(appDir, out, own);
    assertAssetFolder(out, [...pages, ...own]);
    // Only OpenNext's own output folder has a Worker beside the assets; the deploy guards refuse a bare one.
    if (existsSync(path.join(out, "../worker.js"))) {
      const privatePages = PRIVATE_FROM_FILE[argv.includes("--preview") ? "preview" : "production"];
      if (privatePages) writePrivatePages(path.dirname(out), out, await makePrivatePages(SUPPORTED_LOCALES), SUPPORTED_LOCALES);
      wrapWorker(path.dirname(out), siteWideHeaders(generated.headers, { preview: argv.includes("--preview") }), { privatePages });
      if (unknown.length) writeUnknownPages(path.dirname(out), out, unknown);
      console.log(`private pages from a ready file (YL-092): ${privatePages ? "yes" : "no, switch off"}`);
    }
    console.log(`copied ${pages.length} prerendered pages of ${SUPPORTED_LOCALES.length - 1} prefixed locales into ${out}`);
    console.log(`ready answers without the Worker: ${answers.map((a) => a.url).join(" ")}`);
    console.log(`Turkish pages: ${turkish.pages.length} on the list are complete, ${copyTurkish ? `ready in ${READY_DIR}` : "NOT copied (switch off)"}; not on the list: ${turkish.unlisted.join(" ")}`);
    console.log(`Turkish pages at their own address (YL-039): ${own.map((p) => p.url).join(" ") || "none, switch off"}`);
    console.log(`not-found pages for unknown addresses (YL-091): ${unknown.length ? `${unknown.length} ready in ${UNKNOWN_DIR}` : "none, switch off"}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
