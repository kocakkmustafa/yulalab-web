// WEB-181: URL matrix of the static contract. ONE data file, two consumers:
//   1. tests/static-contract.test.ts   (no build: matrix vs next.config.mjs,
//      scripts/cloudflare-static-config.mjs, src/i18n, src/data, src/app)
//   2. e2e/static-contract.spec.ts     (matrix vs a running base, BASE_URL)
// It pins the behaviour that must not change when the host changes
// (Netlify -> Cloudflare). Locale prefix rule: `en` is unprefixed, every other
// locale answers under `/<locale>`.
//
// `worker` is the TARGET on a static asset host:
//   "none"       the first answer is a plain asset/redirect rule; no Worker runs
//   "middleware" needs code (src/middleware.ts logic): a Worker, or an
//                equivalent `_redirects` rule that does not exist today
//   "required"   dynamic route (`/api/*` and the two verification routes)
import { SUPPORTED_LOCALES, localePath, type Locale } from "../../src/i18n/locales";

export type WorkerDependency = "none" | "middleware" | "required";
export type MatrixKind = "page" | "static-file" | "redirect" | "canonical-alias" | "not-found" | "not-found-bare" | "dynamic" | "switched-off";

export type MatrixEntry = {
  id: string;
  kind: MatrixKind;
  /** Request path (GET, no redirects followed for the FIRST answer). */
  path: string;
  locale?: Locale;
  /** Expected FIRST response code; an array lists the codes an env-dependent route may give. */
  firstStatus: number | readonly number[];
  /** Redirects: expected Location (path, or absolute URL for an off-site target). */
  location?: string;
  /** Redirects to this site: the code after following Location once. Off-site targets are never fetched. */
  finalStatus?: number;
  /** Final path the visitor ends on (== `location` for an own-site redirect). */
  finalPath?: string;
  worker: WorkerDependency;
};

export const LOCALES: readonly Locale[] = SUPPORTED_LOCALES;

/** Store-registered and legal pages, plus the hubs: every one is a Worker-less 200 in 14 languages. */
export const STATIC_PAGES = [
  "/",
  "/support",
  "/terms",
  "/privacy",
  "/privacy/lifeos",
  "/privacy/motion",
  "/privacy/braavolabs",
  "/privacy/burunfarki",
  "/delete-account/lifeos",
  "/delete-account/motion",
  "/projects",
  "/lab",
] as const;

/** Static files at fixed addresses. */
export const STATIC_FILES = [
  { path: "/portfolio-registry.json", contentType: /application\/json/ },
  { path: "/robots.txt", contentType: /text\/plain/ },
  { path: "/sitemap.xml", contentType: /xml/ },
  { path: "/version.json", contentType: /application\/json/ },
] as const;

/** Dynamic routes; GET without credentials answers the same on every host. */
export const DYNAMIC_ROUTES = [
  { path: "/api/events", firstStatus: 405 },
  // YL-079: the page that takes a browser out of the visit count.
  { path: "/api/events/opt-out", firstStatus: 200 },
  { path: "/api/field-speed", firstStatus: 405 },
  { path: "/api/leads", firstStatus: 405 },
  { path: "/api/data-request", firstStatus: 405 },
  { path: "/api/data-request/complete", firstStatus: 405 },
  { path: "/api/mail", firstStatus: 401 },
  { path: "/api/mail/events", firstStatus: 405 },
  { path: "/api/mail/timers", firstStatus: 405 },
  { path: "/api/purge", firstStatus: 401 },
  // 503 while the proof-of-work challenge is off, 400 (no purpose) while it is on.
  { path: "/api/challenge", firstStatus: [400, 503] },
  // Liveness probe (WEB-182): always 200. The deep probe is 503 while its secret is unset, 401 without the bearer.
  { path: "/api/health", firstStatus: 200 },
  { path: "/api/health/deep", firstStatus: [401, 503] },
  { path: "/api/health/jobs", firstStatus: [401, 503] },
] as const;

/** The two verification routes (per locale): own nonce policy, rendered per request. */
export const VERIFICATION_ROUTES = ["/data-request/verify", "/motion/consent"] as const;

/** Redirect rules of next.config.mjs, as the matrix sees them (per locale; `en` unprefixed). */
export const REDIRECT_CASES = [
  { from: "/projects/burunfarki", to: "/projects", code: 308 },
  { from: "/privacy/ostinato", to: "/privacy/motion", code: 308 },
  { from: "/case-studies", to: "/lab", code: 307 },
  { from: "/case-studies/some-case", to: "/lab", code: 307 },
  { from: "/case-studies/a/b", to: "/lab", code: 307 },
  { from: "/delete-account/braavolabs", to: "https://www.braavolabs.com/legal/account-deletion", code: 308 },
] as const;

/**
 * WEB-180-D: the eight former runtime OG addresses, now 308 to a static PNG
 * written at build time (scripts/build/og-cards.tsx). Not per locale: these are
 * fixed paths, so they sit outside REDIRECT_CASES.
 */
export const OG_PROJECT_SLUGS = ["braavolabs", "choreia", "gravita", "jablab", "lifeos", "lissom", "ostinato"] as const;
export const OG_REDIRECT_CASES = [
  { from: "/opengraph-image", to: "/opengraph-image/en.png", code: 308 },
  ...OG_PROJECT_SLUGS.map((slug) => ({ from: `/projects/${slug}/opengraph-image`, to: `/og/projects/${slug}.png`, code: 308 })),
] as const;

/** Spellings that lead to the one address of a page (explicit English prefix, case, Simplified Chinese tags). */
export const ALIAS_CASES = [
  { from: "/en", to: "/", worker: "none" }, // a rule of the asset layer: addEnglishPrefixRules()
  { from: "/en/support", to: "/support", worker: "none" },
  { from: "/EN/support", to: "/support" },
  { from: "/TR/support", to: "/tr/support" },
  { from: "/pt-br/support", to: "/pt-BR/support" },
  { from: "/zh-CN/support", to: "/zh-Hans/support" },
] as const;

/** An address without a language is the English page for every browser: nobody is moved (src/i18n/language-line.ts offers the other language). */
export const LANGUAGE_CASES = [
  { from: "/terms", acceptLanguage: "de-DE", to: null },
  { from: "/privacy/motion", acceptLanguage: "ja", to: null },
  { from: "/projects/lifeos", acceptLanguage: "en-US,en;q=0.9", to: null },
  { from: "/terms", acceptLanguage: "nl-NL,nl;q=0.9", to: null },
  { from: "/privacy/lifeos", acceptLanguage: "zh-TW", to: null },
  { from: "/delete-account/motion", acceptLanguage: "ru-RU", to: null },
  { from: "/support", acceptLanguage: "nl,tr;q=0.5", to: null },
  { from: "/support", acceptLanguage: "*", to: null },
] as const;

/** First segment is 4+ letters on purpose: 2-3 letter prefixes with a path under them are a bare 404 (middleware). */
export const NOT_FOUND_PATH = "/yula-404-contract";
export const NOT_FOUND_BARE_PATH = "/sv/privacy";

const isOwnSite = (url: string) => !/^https?:\/\//.test(url);

export function buildMatrix(): MatrixEntry[] {
  const out: MatrixEntry[] = [];
  for (const locale of LOCALES) {
    for (const page of STATIC_PAGES) {
      const p = localePath(locale, page);
      out.push({ id: `page ${p}`, kind: "page", path: p, locale, firstStatus: 200, worker: "none" });
    }
    for (const route of VERIFICATION_ROUTES) {
      const p = localePath(locale, route);
      out.push({ id: `verify ${p}`, kind: "dynamic", path: p, locale, firstStatus: 200, worker: "required" });
    }
    for (const r of REDIRECT_CASES) {
      const from = localePath(locale, r.from);
      const to = isOwnSite(r.to) ? localePath(locale, r.to) : r.to;
      out.push({
        id: `redirect ${from}`,
        kind: "redirect",
        path: from,
        locale,
        firstStatus: r.code,
        location: to,
        ...(isOwnSite(r.to) ? { finalStatus: 200, finalPath: to } : {}),
        worker: "none",
      });
    }
    const missing = localePath(locale, NOT_FOUND_PATH);
    out.push({ id: `404 ${missing}`, kind: "not-found", path: missing, locale, firstStatus: 404, worker: "none" });
    // YL-108: the press page answers a real 404 while its switch (NEXT_PUBLIC_PRESS_PAGE_ENABLED) is off, which is the default.
    out.push({ id: `switched-off ${localePath(locale, "/press")}`, kind: "switched-off", path: localePath(locale, "/press"), locale, firstStatus: 404, worker: "none" });
  }
  for (const r of OG_REDIRECT_CASES) {
    out.push({ id: `og-redirect ${r.from}`, kind: "redirect", path: r.from, firstStatus: r.code, location: r.to, worker: "none" });
  }
  for (const f of STATIC_FILES) {
    out.push({ id: `file ${f.path}`, kind: "static-file", path: f.path, firstStatus: 200, worker: "none" });
  }
  for (const d of DYNAMIC_ROUTES) {
    out.push({ id: `api ${d.path}`, kind: "dynamic", path: d.path, firstStatus: d.firstStatus, worker: "required" });
  }
  for (const a of ALIAS_CASES) {
    out.push({
      id: `alias ${a.from}`,
      kind: "canonical-alias",
      path: a.from,
      firstStatus: /^\/en(\/|$)/i.test(a.from) ? 308 : 307,
      location: a.to,
      finalStatus: 200,
      finalPath: a.to,
      worker: "worker" in a ? a.worker : "middleware",
    });
  }
  // The former English address goes straight to its target, for good (ENGLISH_PREFIX_STATUS).
  for (const r of REDIRECT_CASES.filter((r) => isOwnSite(r.to))) {
    out.push({ id: `redirect /en${r.from}`, kind: "redirect", path: `/en${r.from}`, firstStatus: /^\/case-studies(\/|$)/.test(r.from) ? 307 : 308, location: r.to, finalStatus: 200, finalPath: r.to, worker: "none" });
  }
  out.push({ id: `404 ${NOT_FOUND_BARE_PATH}`, kind: "not-found-bare", path: NOT_FOUND_BARE_PATH, firstStatus: 404, worker: "middleware" });
  return out;
}

export const URL_MATRIX: readonly MatrixEntry[] = buildMatrix();
