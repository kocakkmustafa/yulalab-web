import { registerHooks } from "node:module";
import { beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match";
import { DEFAULT_LOCALE, ENGLISH_PREFIX_STATUS, isLocale, localePath, SUPPORTED_LOCALES } from "@/i18n/locales";
import { REDIRECT_CASES, STATIC_PAGES, VERIFICATION_ROUTES } from "./fixtures/url-matrix";

// YL-LANG: until 2026-12 an address without a language was Turkish, /tr/x led to /x and English lay under /en. Every address
// of that time goes on working: address -> language, final address, number of steps. And the other way round: a visitor who
// was on the new version with a saved choice or a kept redirect is served by the version before, if it has to come back.
registerHooks({
  resolve: (specifier, context, next) => next(specifier === "next/server" ? "next/server.js" : specifier, context),
});
const { default: middleware } = await import("@/middleware");
const { default: createMiddleware } = await import("next-intl/middleware");

const ORIGIN = "https://yulalab.com";
type Rule = { source: string; destination: string; permanent?: boolean };
let rules: Rule[];
beforeAll(async () => {
  rules = (await (await import("../next.config.mjs")).default.redirects!()) as Rule[];
});

/** The version before, as far as languages go: Turkish at the root, the browser and the cookie decide, /tr/x leads to /x. */
const before = createMiddleware({ locales: SUPPORTED_LOCALES, defaultLocale: "tr", localePrefix: "as-needed" });

type Site = "now" | "before";
type Visitor = { browser?: string; cookie?: string };
type Answer = { status: number; to: string | null; permanent: boolean; cookie?: string };

function answer(site: Site, url: string, { browser = "tr", cookie }: Visitor): Answer {
  for (const r of site === "now" ? rules : []) {
    const params = getPathMatch(r.source, { removeUnnamedParams: true, strict: false })(url) as Record<string, string> | false;
    if (!params) continue;
    const to = Object.entries(params).reduce((d, [k, v]) => d.replaceAll(`:${k}`, String(v)), r.destination);
    return { status: r.permanent ? 308 : 307, to, permanent: Boolean(r.permanent) };
  }
  const headers = { host: "yulalab.com", "accept-language": browser, ...(cookie ? { cookie: `NEXT_LOCALE=${cookie}` } : {}) };
  const res = (site === "now" ? middleware : before)(new NextRequest(`${ORIGIN}${url}`, { headers }));
  const location = res.headers.get("location");
  return { status: res.status, to: location && location.replace(ORIGIN, ""), permanent: [301, 308].includes(res.status), cookie: /NEXT_LOCALE=([^;]+)/.exec(res.headers.get("set-cookie") ?? "")?.[1] };
}

/** Follows redirects like a browser, with the cookie an answer sets. `kept`: permanent redirects it has seen before and answers itself. */
function walk(site: Site, from: string, visitor: Visitor = {}, kept = new Map<string, string>()) {
  let url = from;
  const statuses: number[] = [];
  for (;;) {
    const own = kept.get(url);
    const got: Answer = own === undefined ? answer(site, url, visitor) : { status: 308, to: own, permanent: true };
    if (got.cookie) visitor = { ...visitor, cookie: got.cookie };
    if (got.to === null) break;
    statuses.push(got.status);
    if (got.permanent) kept.set(url, got.to);
    url = got.to;
    if (/^https?:/.test(url)) break;
    if (statuses.length > 4) throw new Error(`${from}: no end, last ${url}`);
  }
  const first = url.split("/")[1];
  return { url, language: isLocale(first) ? first : site === "now" ? DEFAULT_LOCALE : "tr", steps: statuses.length, statuses };
}

const OWN_REDIRECTS = REDIRECT_CASES.filter((r) => r.to.startsWith("/"));
const PAGES = [...STATIC_PAGES, ...VERIFICATION_ROUTES, "/contact", "/start", "/consulting", "/notes", "/projects/lifeos"];

describe("every former address goes on working", () => {
  // The ones that stand in apps, stores and mails, written out: address, language, final address, steps.
  it.each([
    ["/", "en", "/", 0],
    ["/tr", "tr", "/tr", 0],
    ["/en", "en", "/", 1],
    ["/de", "de", "/de", 0],
    ["/privacy/lifeos", "en", "/privacy/lifeos", 0],
    ["/tr/privacy/lifeos", "tr", "/tr/privacy/lifeos", 0],
    ["/en/privacy/lifeos", "en", "/privacy/lifeos", 1],
    ["/ar/privacy/lifeos", "ar", "/ar/privacy/lifeos", 0],
    ["/privacy/motion", "en", "/privacy/motion", 0],
    ["/privacy/ostinato", "en", "/privacy/motion", 1],
    ["/tr/privacy/ostinato", "tr", "/tr/privacy/motion", 1],
    ["/en/privacy/ostinato", "en", "/privacy/motion", 1],
    ["/delete-account/lifeos", "en", "/delete-account/lifeos", 0],
    ["/tr/delete-account/lifeos", "tr", "/tr/delete-account/lifeos", 0],
    ["/en/delete-account/lifeos", "en", "/delete-account/lifeos", 1],
    ["/delete-account/motion", "en", "/delete-account/motion", 0],
    ["/en/delete-account/motion", "en", "/delete-account/motion", 1],
    ["/support", "en", "/support", 0],
    ["/en/support", "en", "/support", 1],
    ["/terms", "en", "/terms", 0],
    ["/en/projects/burunfarki", "en", "/projects", 1],
    ["/en/case-studies/some-case", "en", "/lab", 1],
    ["/en/start", "en", "/start", 1],
    ["/tr/data-request/verify", "tr", "/tr/data-request/verify", 0],
    ["/en/data-request/verify", "en", "/data-request/verify", 1],
    ["/en/motion/consent", "en", "/motion/consent", 1],
    ["/pt-br/support", "pt-BR", "/pt-BR/support", 1],
  ] as const)("%s: in %s at %s, %i steps", (from, language, url, steps) => {
    for (const visitor of [{}, { browser: "de-DE" }, { browser: "nl", cookie: "ja" }]) {
      expect(walk("now", from, visitor)).toMatchObject({ language, url, steps });
    }
  });

  it("all pages in all languages: at most one step, and the language of the address is kept", () => {
    for (const page of PAGES) {
      for (const locale of SUPPORTED_LOCALES) {
        const former = `/${locale}${page === "/" ? "" : page}`;
        expect(walk("now", former), former).toMatchObject({ url: localePath(locale, page), language: locale, statuses: locale === "en" ? [308] : [] });
      }
      expect(walk("now", page), page).toMatchObject({ url: page, language: "en", steps: 0 });
    }
    // What the server does. Whoever chose another language is then taken to it by the page (e2e/language-line.spec.ts).
    for (const { from, to } of OWN_REDIRECTS) {
      for (const locale of SUPPORTED_LOCALES) {
        expect(walk("now", `/${locale}${from}`), `/${locale}${from}`).toMatchObject({ url: localePath(locale, to), language: locale, steps: 1 });
      }
    }
  });

  it("no answer that a browser keeps names another language, or takes the language out of an address", () => {
    expect(ENGLISH_PREFIX_STATUS).toBe(308);
    for (const from of [...PAGES, ...OWN_REDIRECTS.map((r) => r.from)].flatMap((p) => [p, ...SUPPORTED_LOCALES.map((l) => `/${l}${p === "/" ? "" : p}`)])) {
      const kept = new Map<string, string>();
      walk("now", from, {}, kept);
      // The former `/en` address leads to an address without a language, which is English.
      for (const [url, to] of kept) expect(url.split("/")[1] === DEFAULT_LOCALE ? !isLocale(to.split("/")[1]) : to.split("/")[1] === url.split("/")[1] || !isLocale(url.split("/")[1]) && !isLocale(to.split("/")[1]), `${url} -> ${to}`).toBe(true);
    }
  });
});

describe("the way back to the version before, after some days of this one", () => {
  it("the model of that version is right: Turkish at the root, English under /en", () => {
    expect(walk("before", "/terms")).toMatchObject({ language: "tr", url: "/terms", steps: 0 });
    expect(walk("before", "/terms", { browser: "en" })).toMatchObject({ language: "en", url: "/en/terms", steps: 1 });
    expect(walk("before", "/tr/terms")).toMatchObject({ language: "tr", url: "/terms", steps: 1 });
  });

  // `/en/x` answers 308 and a browser keeps it (ENGLISH_PREFIX_STATUS). The version before serves English under `/en` and
  // sends an English reader from `/x` back there: for a saved English choice the two answer each other without end, and
  // everybody else needs a second step to their own language. That is what the permanent answer costs
  // against that version; it is accepted and pinned here as it is.
  const circle = /: no end, last /;

  it("with every saved choice and every redirect the browser kept, each address of both versions has an end in its language", () => {
    for (const page of PAGES) {
      const all = new Map<string, string>();
      for (const locale of SUPPORTED_LOCALES) {
        const former = `/${locale}${page === "/" ? "" : page}`;
        const kept = new Map<string, string>();
        for (const url of [localePath(locale, page), former]) walk("now", url, {}, kept);
        for (const [url, to] of kept) all.set(url, to);
        // An address that names a language keeps it, whatever was chosen; one step at the most.
        for (const cookie of [undefined, ...SUPPORTED_LOCALES]) {
          const go = () => walk("before", former, { cookie, browser: "de-DE" }, new Map(kept));
          if (locale === DEFAULT_LOCALE) {
            // The kept 308. Turkish is at the root there, so a saved Turkish choice stops after the kept step.
            if (cookie === DEFAULT_LOCALE) expect(go, `${former} cookie ${cookie}`).toThrow(circle);
            else expect(go(), `${former} cookie ${cookie}`).toMatchObject({ steps: cookie === "tr" ? 1 : 2, language: cookie ?? "de" });
            continue;
          }
          const named = go();
          expect(named.steps, `${former} cookie ${cookie}`).toBeLessThanOrEqual(1);
          expect(named.language, `${former} cookie ${cookie}`).toBe(locale);
        }
      }
      // The plain address: the saved choice, else the browser, as that version always did.
      for (const cookie of [undefined, ...SUPPORTED_LOCALES]) {
        const go = () => walk("before", page, { cookie, browser: "de-DE" }, new Map(all));
        if (cookie === DEFAULT_LOCALE) {
          expect(go, `${page} cookie ${cookie}`).toThrow(circle);
          continue;
        }
        const plain = go();
        expect(plain.language, `${page} cookie ${cookie}`).toBe(cookie ?? "de");
        expect(plain.steps).toBeLessThanOrEqual(1);
      }
    }
  }, 60_000);

  it("a Turkish address of this version ends in Turkish there, for a Turkish browser and for one that chose it", () => {
    for (const page of PAGES) {
      const former = `/tr${page === "/" ? "" : page}`;
      expect(walk("before", former, { browser: "tr" }), former).toMatchObject({ url: page, language: "tr", steps: 1 });
      expect(walk("before", former, { browser: "en", cookie: "tr" }), former).toMatchObject({ url: page, language: "tr", steps: 1 });
    }
  });
});
