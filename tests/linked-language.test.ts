import { registerHooks } from "node:module";
import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { endsInEnglish } from "@/i18n/linked-language";
import { LANGUAGE_CASES } from "./fixtures/url-matrix";

// The real next-intl middleware, not a mock (see tests/own-origin-redirect.test.ts for the hook).
registerHooks({
  resolve: (specifier, context, next) => next(specifier === "next/server" ? "next/server.js" : specifier, context),
});
const { default: middleware } = await import("@/middleware");

const ORIGIN = "https://yulalab.com";
function open(path: string, language?: string, cookie?: string, site?: string) {
  const headers: Record<string, string> = {};
  if (language !== undefined) headers["accept-language"] = language;
  if (site) headers["sec-fetch-site"] = site;
  if (cookie) headers.cookie = `NEXT_LOCALE=${cookie}`;
  const res = middleware(new NextRequest(`${ORIGIN}${path}`, { headers }));
  const location = res.headers.get("location");
  return { status: res.status, to: location === null ? null : location.replace(ORIGIN, ""), res };
}

const LINKED = [
  "/terms", "/support", "/privacy", "/privacy/lifeos", "/privacy/motion", "/privacy/braavolabs",
  "/delete-account/lifeos", "/delete-account/motion", "/projects/lifeos", "/motion/consent",
];
const NOT_OURS = ["nl-NL", "ru-RU,ru;q=0.9", "sv", "zh-TW", "zh-Hant-TW,zh-Hant;q=0.9", "nl,zh-HK;q=0.8", "uk-UA,tr;q=0", "yue-Hant-HK,yue;q=0.9", "cmn-Hant-TW", "cmn-TW", "nan-Hant-TW", "hak-TW"];

describe("YL-027: a browser that asks only for languages we do not have", () => {
  it.each(LINKED)("%s opens in English", (path) => {
    for (const language of NOT_OURS) {
      expect(open(path, language), `${path} ${language}`).toMatchObject({ status: 307, to: `/en${path}` });
    }
  });

  it.each(LANGUAGE_CASES)("address matrix: $from for $acceptLanguage", ({ from, acceptLanguage, to }) => {
    expect(open(from, acceptLanguage).to).toBe(to);
  });

  it("without a language header, or with `*` alone, the address stays the Turkish page", () => {
    for (const path of LINKED) {
      for (const language of [undefined, "", "*", "*;q=0.5"]) expect(open(path, language).to, `${path} ${language}`).toBeNull();
    }
  });

  it("any of our languages, at any rank, is chosen as before", () => {
    const cases: [string, string | null][] = [
      ["tr-TR", null], ["nl, tr;q=0.5", null], ["nl,en;q=0.8", "/en/terms"], ["nl,de;q=0.3", "/de/terms"], ["zh-TW,ja;q=0.5", "/ja/terms"],
      ["es-ES", "/es-419/terms"], ["pt-PT", "/pt-BR/terms"], ["zh-CN", "/zh-Hans/terms"], ["zh-TW,zh-CN;q=0.5", "/zh-Hans/terms"], ["yue-Hant-HK,ja;q=0.5", "/ja/terms"], ["yue-Hans-CN", "/zh-Hans/terms"],
    ];
    for (const [language, to] of cases) expect(open("/terms", language).to, language).toBe(to);
  });

  it("a language close to one of ours keeps it, as on every other page", () => {
    const cases = { "ca-ES": "es-419", gl: "es-419", "ms-MY": "id", "in-ID": "id", br: "fr", "cmn-Hans-CN": "zh-Hans" };
    for (const [language, locale] of Object.entries(cases)) {
      expect(open("/terms", language).to, language).toBe(`/${locale}/terms`);
      expect(open("/about", language).to, language).toBe(`/${locale}/about`);
    }
  });

  it("links and prefetches inside our own pages do not switch a reader of the Turkish page to English", () => {
    for (const path of LINKED) {
      const inside = open(path, "nl-NL", undefined, "same-origin");
      expect(inside, path).toMatchObject({ status: 200, to: null });
      expect(inside.res.headers.get("set-cookie") ?? "", path).not.toContain("NEXT_LOCALE=en");
      for (const site of ["none", "cross-site", "same-site"]) expect(open(path, "nl-NL", undefined, site).to, `${path} ${site}`).toBe(`/en${path}`);
    }
  });

  it("the saved language wins: Turkish stays, German goes to German", () => {
    for (const path of LINKED) {
      expect(open(path, "nl-NL", "tr").to, path).toBeNull();
      expect(open(path, "nl-NL", "de").to, path).toBe(`/de${path}`);
    }
  });

  it("a language in the address wins, and choosing Turkish does not loop", () => {
    expect(open("/de/terms", "nl-NL")).toMatchObject({ status: 200, to: null });
    expect(open("/en/terms", "nl-NL")).toMatchObject({ status: 200, to: null });
    const chosen = open("/tr/terms", "nl-NL");
    expect(chosen).toMatchObject({ status: 307, to: "/terms" });
    const saved = /NEXT_LOCALE=([^;]+)/.exec(chosen.res.headers.get("set-cookie") ?? "")?.[1];
    expect(saved).toBe("tr");
    expect(open("/terms", "nl-NL", saved)).toMatchObject({ status: 200, to: null });
  });

  it("the parental-consent page: query kept; its token is after `#`, which a browser never sends and keeps on a redirect", () => {
    const { res, to } = open("/motion/consent?a=1", "nl-NL");
    expect(to).toBe("/en/motion/consent?a=1");
    // Same answer as for an English browser, header by header: caches and rules treat both alike.
    const english = open("/motion/consent?a=1", "en").res;
    expect([...res.headers]).toEqual([...english.headers]);
    expect(res.status).toBe(english.status);
  });

  it("the verification page of data requests and all other pages behave as before", () => {
    for (const path of ["/data-request/verify", "/", "/about", "/contact", "/lab"]) expect(open(path, "nl-NL").to, path).toBeNull();
  });

  it("a request with a body is answered like one without", () => {
    for (const language of ["zh-TW", "yue-HK", "nl-NL"]) {
      const post = new NextRequest(`${ORIGIN}/terms`, { method: "POST", body: "a=1", headers: { "accept-language": language } });
      const res = middleware(post);
      expect([res.status, res.headers.get("location")], language).toEqual([307, `${ORIGIN}/en/terms`]);
      expect(post.bodyUsed).toBe(false);
    }
  });

  it("stays on our own origin", () => {
    for (const path of ["/privacy/%2F%2Fevil.example", "/privacy/%5Cevil.example", "/projects//evil.example"]) {
      const { status, to } = open(path, "nl-NL");
      expect(status === 400 || to === null || (to.startsWith("/") && !to.startsWith("//")), `${path} ${status} ${to}`).toBe(true);
    }
  });
});

describe("the header rule itself", () => {
  it("is true only for the one case", () => {
    const rule = (path: string, sent: string | null, usable = sent, site: string | null = null) => endsInEnglish(path, sent, usable, site);
    expect(rule("/terms", "nl")).toBe(true);
    expect(rule("/terms", "zh-TW", "")).toBe(true);
    expect(rule("/terms", null)).toBe(false);
    expect(rule("/terms", "nl,tr;q=0.1")).toBe(false);
    expect(rule("/about", "nl")).toBe(false);
    expect(rule("/terms", "%%%")).toBe(false);
    expect(rule("/terms", "nl", "nl", "same-origin")).toBe(false);
  });
});
