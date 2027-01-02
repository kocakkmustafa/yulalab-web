import { registerHooks } from "node:module";
import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { ownOriginTarget } from "@/lib/own-origin-redirect";
import nextConfig from "../next.config.mjs";

// The real next-intl middleware, not a mock. It imports "next/server" without an extension, which plain
// Node cannot resolve; the hook only adds the extension.
registerHooks({
  resolve: (specifier, context, next) => next(specifier === "next/server" ? "next/server.js" : specifier, context),
});
const { default: middleware, config } = await import("@/middleware");

const ORIGIN = "https://yulalab.com";
const HUB = "https://links.yulalab.com";
const matcher = new RegExp(`^${config.matcher[0]}$`);

function call(path: string, headers: Record<string, string> = {}) {
  const req = new NextRequest(`${ORIGIN}${path}`, { headers });
  // Addresses outside the matcher (a plain dot in the path) never reach the middleware.
  return matcher.test(new URL(req.url).pathname) ? middleware(req) : undefined;
}

/** Where a browser goes, for the absolute target and for the form without origin that Next sends. */
function opened(location: string, path: string): string[] {
  const absolute = new URL(location, ORIGIN);
  const short = absolute.origin === ORIGIN ? absolute.href.slice(ORIGIN.length) : absolute.href;
  const base = `${ORIGIN}${path}`;
  return [absolute.origin, URL.canParse(short, base) ? new URL(short, base).origin : "invalid"];
}

const ALIASES = ["TR", "Tr", "EN", "eS-419", "PT-br", "zh-cn", "zh-SG", "zh-hans-cn", "ZH-HANS-SG"];
const PREFIXES = ["", ...SUPPORTED_LOCALES, ...ALIASES];
const CONTROLS = [...Array(32).keys(), 0x7f].map((code) => `%${code.toString(16).padStart(2, "0")}`);
const FILLERS = [...CONTROLS, "%C2%85", "%2e", "%2E%2e", "x%2F%2e%2e", "%5C", "\\", "@", "user@", "", "%20", "%3A", "x"];
const twice = (text: string) => text.replaceAll("%", "%25");

function* addresses() {
  let count = 0;
  for (const prefix of PREFIXES) {
    for (const filler of FILLERS) {
      for (const form of new Set([filler, twice(filler), `${filler}%09`, `%0a${filler}`])) {
        for (const slash of ["/", "%2F", "%2F%2F", "%252F", "%5C", "%09%2F"]) {
          for (const first of ["/", "%2F"]) {
            const path = `${prefix ? `/${prefix}${first}` : "/"}${form}${slash}evil%2eexample`;
            yield count++ % 2 ? path : `${path}?next=//evil.example`;
          }
        }
      }
    }
  }
}

describe("redirects stay on our own origin (YL-SEC-01)", () => {
  it.each(["tr", "en"])("no generated address leads to another site (visitor language %s)", (language) => {
    const wrong: string[] = [];
    const thrown: string[] = [];
    let redirects = 0;
    let refused = 0;
    for (const path of addresses()) {
      let res: ReturnType<typeof call>;
      try {
        res = call(path, { "accept-language": language });
      } catch (error) {
        // next-intl cannot build its `Link` header for such an address: an error, so no answer with a target.
        // Next itself shortens a plain "//" (308) before the middleware runs.
        thrown.push(path);
        expect(String(error)).toContain("Invalid URL");
        continue;
      }
      if (res?.status === 400) refused += 1;
      const location = res?.headers.get("location");
      if (!location) continue;
      redirects += 1;
      const target = new URL(location, ORIGIN);
      const foreign = opened(location, path).some((origin) => origin !== ORIGIN);
      if (foreign || /%(?:[01][0-9a-f]|7f|5c)/i.test(target.pathname)) wrong.push(`${path} -> ${location}`);
    }
    expect(wrong.slice(0, 5)).toEqual([]);
    expect(thrown.filter((path) => !new URL(ORIGIN + path).pathname.includes("//")).slice(0, 5)).toEqual([]);
    // The set must reach both answers, or it proves nothing.
    expect(redirects).toBeGreaterThan(500);
    expect(refused).toBeGreaterThan(500);
  }, 120_000);

  it.each([
    "/en/%09/evil%2eexample", "/en/%0A/evil%2eexample", "/EN/%0d/evil%2eexample", "/en%2F%09%2Fevil%2eexample",
    "/en/%2e%2F%2Fevil%2eexample", "/en/%252e%2F%2Fevil%2eexample", "/en/x%2F%2e%2e%2F%2Fevil%2eexample",
    "/EN/%2e%2e%2F%2Fevil%2eexample", "/zh-cn/%2e%2e%2F%2Fevil%2eexample", "/en/%2509/evil%2eexample",
    "/en/%2e%2F%2Fuser@evil%2eexample?x=1", "/en/%00/a", "/EN/a%7Fb", "/en/a%255Cb", "/en/a%25C2%2585b",
  ])("answers 400 without a target or cookie: %s", (path) => {
    const res = call(path)!;
    expect(res.status).toBe(400);
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("a language in the address, or none, is served in place: control characters and backslashes lead nowhere", () => {
    // These two were redirects of the library to the visitor's language; with the address alone deciding there is none.
    for (const path of ["/%09/evil%2eexample", "/a%5Cb", "/tr/%09/evil%2eexample", "/tr/%00/a", "/de/a%255Cb", "/tr//evil%2eexample"]) {
      const res = call(path, { "accept-language": "de", cookie: "NEXT_LOCALE=de" })!;
      expect(res.headers.get("location"), path).toBeNull();
      expect(new URL(res.headers.get("x-middleware-rewrite") ?? ORIGIN).origin, path).toBe(ORIGIN);
    }
  });

  it("does not send a visitor to a host from x-forwarded-host", () => {
    const foreign = { "accept-language": "de", "x-forwarded-host": "evil.example" };
    expect(call("/en/faq?a=1", foreign)!.headers.get("location")).toBe(`${ORIGIN}/faq?a=1`);
    expect(call("/faq?a=1", foreign)!.headers.get("location")).toBeNull();
    // Nor to another scheme on our own host.
    for (const scheme of ["http", "ftp"]) {
      const headers = { ...foreign, host: "yulalab.com", "x-forwarded-host": "yulalab.com", "x-forwarded-proto": scheme };
      expect(call("/en/faq", headers)!.headers.get("location")).toBe(`${ORIGIN}/faq`);
      expect(call("/faq", headers)!.headers.get("location")).toBeNull();
    }
    // `next start` knows itself as localhost: Next sends the target of our own redirect without that name (`opened` above).
    const host = "127.0.0.1:4189";
    const res = middleware(new NextRequest("http://localhost:4189/en/faq", { headers: { host, "x-forwarded-host": host } }));
    expect(res.headers.get("location")).toBe("http://localhost:4189/faq");
  });

  it("passes next-intl's other answers through, without the language list every page has in its HTML (YL-041)", () => {
    const res = call("/privacy?a=1", { "accept-language": "tr" })!;
    expect(res.headers.get("x-middleware-rewrite")).toBe(`${ORIGIN}/en/privacy?a=1`);
    expect(res.headers.get("x-middleware-request-x-next-intl-locale")).toBe("en");
    expect(res.headers.has("link")).toBe(false);
  });

  it("keeps ordinary redirects and queries, and touches no cookie", () => {
    for (const prefix of PREFIXES.filter(Boolean)) {
      const locale = SUPPORTED_LOCALES.find((l) => l.toLowerCase() === prefix.toLowerCase()) ?? "zh-Hans";
      const res = call(`/${prefix}/projects/lifeos?a=1&b=%2F%2Fx`)!;
      if (prefix === locale && locale !== "en") {
        expect(res.headers.get("location")).toBeNull();
        continue;
      }
      const path = `${locale === "en" ? "" : `/${locale}`}/projects/lifeos?a=1&b=%2F%2Fx`;
      expect(res.status).toBe(locale === "en" ? 308 : 307);
      expect(res.headers.get("location")).toBe(`${ORIGIN}${path}`);
      expect(res.headers.get("set-cookie")).toBeNull();
    }
    for (const [from, to] of [
      ["/en", "/"], ["/EN/", "/"], ["/TR", "/tr"], ["/en/%C3%A7ay%20a", "/%C3%A7ay%20a"], ["/en/a@b:c", "/a@b:c"],
      ["/en/data-request/verify", "/data-request/verify"], ["/DE/motion/consent", "/de/motion/consent"],
    ]) {
      expect(call(from)!.headers.get("location"), from).toBe(`${ORIGIN}${to}`);
    }
    // Neither the browser's language nor a saved one, known or not, moves anybody or writes a cookie.
    for (const cookie of ["", "NEXT_LOCALE=de", "NEXT_LOCALE=zz"]) {
      const german = call("/faq?a=1", { "accept-language": "de", ...(cookie ? { cookie } : {}) })!;
      expect([german.headers.get("location"), german.headers.get("set-cookie")], cookie).toEqual([null, null]);
    }
  });

  it("sends the links alias only to the fixed hub", () => {
    for (const prefix of PREFIXES) {
      const res = call(`${prefix ? `/${prefix}` : ""}/links?to=//evil.example`)!;
      expect(res.status).toBe(308);
      const target = new URL(res.headers.get("location")!);
      expect(target.origin).toBe(HUB);
      expect(target.pathname).toBe("/");
      expect([...target.searchParams.keys()].filter((key) => key !== "lang")).toEqual([]);
    }
  });

  it("next.config redirects have fixed targets; only the locale comes from the address", async () => {
    const rules = await nextConfig.redirects!();
    expect(rules.length).toBeGreaterThan(0);
    for (const { source, destination } of rules) {
      if (!destination.startsWith("/")) {
        expect(destination).toBe("https://www.braavolabs.com/legal/account-deletion");
        continue;
      }
      const fixed = destination.replace(/^\/:locale(?=\/[a-z])/, "");
      expect(fixed, source).toMatch(/^\/[a-z][\w./-]*$/);
      if (fixed !== destination) expect(source).toContain("/:locale(");
    }
  });
});

describe("ownOriginTarget", () => {
  it("checks the text that is sent, not only the parsed origin", () => {
    const refused = ["//evil.example", "/.//evil.example", "/a/..//evil.example", "//yulalab.com/x", "//", "/%2e//x"];
    for (const path of refused) expect(ownOriginTarget(`${ORIGIN}/`, path), path).toBeNull();
    expect(ownOriginTarget(`${ORIGIN}/old?q=1`, "/a//b")!.href).toBe(`${ORIGIN}/a//b?q=1`);
    expect(ownOriginTarget(`${ORIGIN}/old?q=1`, "/a", "?z=2")!.href).toBe(`${ORIGIN}/a?z=2`);
  });
});
