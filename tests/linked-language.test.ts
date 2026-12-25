import { registerHooks } from "node:module";
import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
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
  const page = res.headers.get("x-middleware-rewrite")?.replace(ORIGIN, "") ?? null;
  return { status: res.status, to: location === null ? null : location.replace(ORIGIN, ""), page, res };
}

const LINKED = [
  "/terms", "/support", "/privacy", "/privacy/lifeos", "/privacy/motion", "/privacy/braavolabs",
  "/delete-account/lifeos", "/delete-account/motion", "/projects/lifeos", "/motion/consent",
];
const NOT_OURS = ["nl-NL", "ru-RU,ru;q=0.9", "sv", "zh-TW", "zh-Hant-TW,zh-Hant;q=0.9", "nl,zh-HK;q=0.8", "uk-UA,tr;q=0", "yue-Hant-HK,yue;q=0.9", "cmn-Hant-TW", "cmn-TW", "nan-Hant-TW", "hak-TW"];
const OURS = ["tr-TR", "nl, tr;q=0.5", "nl,en;q=0.8", "nl,de;q=0.3", "zh-TW,ja;q=0.5", "es-ES", "pt-PT", "zh-CN", "yue-Hans-CN", "ca-ES", "gl", "ms-MY", "in-ID", "br", "cmn-Hans-CN"];

describe("pages that apps, stores and mails open without a language in the address", () => {
  it.each(LINKED)("%s is the English page, at once, for every browser language", (path) => {
    for (const language of [...NOT_OURS, ...OURS, undefined, "", "*", "*;q=0.5", "%%%"]) {
      expect(open(path, language), `${path} ${language}`).toMatchObject({ status: 200, to: null, page: `/en${path}` });
    }
  });

  it.each(LANGUAGE_CASES)("address matrix: $from for $acceptLanguage", ({ from, acceptLanguage, to }) => {
    expect(open(from, acceptLanguage).to).toBe(to);
  });

  it("all other pages do the same", () => {
    for (const path of ["/data-request/verify", "/", "/about", "/contact", "/lab"]) {
      expect(open(path, "de"), path).toMatchObject({ status: 200, to: null });
    }
  });

  it("it makes no difference where the visitor comes from, and nothing is saved", () => {
    for (const path of LINKED) {
      for (const site of ["same-origin", "none", "cross-site", "same-site"]) {
        const { to, res } = open(path, "nl-NL", undefined, site);
        expect([to, res.headers.get("set-cookie")], `${path} ${site}`).toEqual([null, null]);
      }
    }
  });

  it("a saved language does not move anybody on the server: the page itself does it (language-line.test.ts)", () => {
    for (const path of LINKED) {
      for (const saved of ["tr", "de"]) expect(open(path, "nl-NL", saved), path).toMatchObject({ status: 200, to: null, page: `/en${path}` });
    }
  });

  it("a language in the address wins over browser and saved choice, and nothing loops", () => {
    for (const locale of SUPPORTED_LOCALES.filter((l) => l !== "en")) {
      expect(open(`/${locale}/terms`, "nl-NL", "de"), locale).toMatchObject({ status: 200, to: null });
    }
    const english = open("/en/terms", "nl-NL", "tr");
    expect(english).toMatchObject({ status: 307, to: "/terms" });
    expect(english.res.headers.get("set-cookie")).toBeNull();
    expect(open(english.to!, "nl-NL", "tr")).toMatchObject({ status: 200, to: null });
  });

  it("the parental-consent page: query kept; its token is after `#`, which a browser never sends and keeps on a redirect", () => {
    expect(open("/en/motion/consent?a=1", "nl-NL").to).toBe("/motion/consent?a=1");
    // Same answer for every browser, header by header: caches and rules treat all alike.
    const answers = ["nl-NL", "en", "de"].map((language) => open("/motion/consent?a=1", language).res);
    for (const res of answers) expect([...res.headers].filter(([k]) => k !== "x-middleware-request-accept-language")).toEqual([...answers[0].headers].filter(([k]) => k !== "x-middleware-request-accept-language"));
  });

  it("a request with a body is answered like one without", () => {
    for (const language of ["zh-TW", "yue-HK", "nl-NL"]) {
      const post = new NextRequest(`${ORIGIN}/terms`, { method: "POST", body: "a=1", headers: { "accept-language": language } });
      const res = middleware(post);
      expect([res.status, res.headers.get("location")], language).toEqual([200, null]);
      expect(post.bodyUsed).toBe(false);
    }
  });

  it("stays on our own origin", () => {
    for (const path of ["/privacy/%2F%2Fevil.example", "/privacy/%5Cevil.example", "/projects//evil.example", "/en/privacy/%2F%2Fevil.example", "/en/projects//evil.example"]) {
      const { status, to } = open(path, "nl-NL");
      expect(status === 400 || to === null || (to.startsWith("/") && !to.startsWith("//")), `${path} ${status} ${to}`).toBe(true);
    }
  });
});
