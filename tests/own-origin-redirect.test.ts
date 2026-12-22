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
    "/tr/%09/evil%2eexample", "/tr/%0A/evil%2eexample", "/TR/%0d/evil%2eexample", "/tr%2F%09%2Fevil%2eexample",
    "/tr/%2e%2F%2Fevil%2eexample", "/tr/%252e%2F%2Fevil%2eexample", "/tr/x%2F%2e%2e%2F%2Fevil%2eexample",
    "/EN/%2e%2e%2F%2Fevil%2eexample", "/zh-cn/%2e%2e%2F%2Fevil%2eexample", "/tr/%2509/evil%2eexample",
    "/tr/%2e%2F%2Fuser@evil%2eexample?x=1", "/tr/%00/a", "/EN/a%7Fb", "/tr/a%255Cb", "/tr/a%25C2%2585b",
  ])("answers 400 without a target or cookie: %s", (path) => {
    const res = call(path)!;
    expect(res.status).toBe(400);
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("refuses control characters and backslashes in next-intl's own redirect", () => {
    expect(call("/%09/evil%2eexample", { "accept-language": "en" })!.status).toBe(400);
    expect(call("/a%5Cb", { "accept-language": "en" })!.status).toBe(400);
  });

  it("does not send a visitor to a host from x-forwarded-host", () => {
    const foreign = { "accept-language": "en", "x-forwarded-host": "evil.example" };
    expect(call("/faq?a=1", foreign)!.headers.get("location")).toBe(`${ORIGIN}/en/faq?a=1`);
    // Nor to another scheme on our own host.
    for (const scheme of ["http", "ftp"]) {
      const headers = { ...foreign, host: "yulalab.com", "x-forwarded-host": "yulalab.com", "x-forwarded-proto": scheme };
      expect(call("/faq", headers)!.headers.get("location")).toBe(`${ORIGIN}/en/faq`);
    }
    // `next start` knows itself as localhost: the name the visitor asked for is kept, also behind TLS.
    for (const scheme of ["http", "https"]) {
      const host = "127.0.0.1:4189";
      const headers = { "accept-language": "en", host, "x-forwarded-host": host, "x-forwarded-proto": scheme };
      const res = middleware(new NextRequest("http://localhost:4189/faq", { headers }));
      expect(res.headers.get("location")).toBe(`${scheme}://${host}/en/faq`);
    }
  });

  it("passes next-intl's other answers through unchanged", () => {
    const res = call("/privacy?a=1", { "accept-language": "tr" })!;
    expect(res.headers.get("x-middleware-rewrite")).toBe(`${ORIGIN}/tr/privacy?a=1`);
    expect(res.headers.get("x-middleware-request-x-next-intl-locale")).toBe("tr");
    expect(res.headers.get("link")).toContain(`<${ORIGIN}/en/privacy>; rel="alternate"; hreflang="en"`);
  });

  it("keeps ordinary redirects, queries and cookies", () => {
    for (const prefix of PREFIXES.filter(Boolean)) {
      const locale = SUPPORTED_LOCALES.find((l) => l.toLowerCase() === prefix.toLowerCase()) ?? "zh-Hans";
      const res = call(`/${prefix}/projects/lifeos?a=1&b=%2F%2Fx`)!;
      if (prefix === locale && locale !== "tr") {
        expect(res.headers.get("location")).toBeNull();
        continue;
      }
      const path = `${locale === "tr" ? "" : `/${locale}`}/projects/lifeos?a=1&b=%2F%2Fx`;
      expect(res.status).toBe(307);
      expect(res.headers.get("location")).toBe(`${ORIGIN}${path}`);
      expect(res.headers.get("set-cookie")).toContain(`NEXT_LOCALE=${locale}`);
    }
    for (const [from, to] of [
      ["/tr", "/"], ["/TR/", "/"], ["/EN", "/en"], ["/tr/%C3%A7ay%20a", "/%C3%A7ay%20a"], ["/tr/a@b:c", "/a@b:c"],
      ["/tr/data-request/verify", "/data-request/verify"], ["/DE/motion/consent", "/de/motion/consent"],
    ]) {
      expect(call(from)!.headers.get("location"), from).toBe(`${ORIGIN}${to}`);
    }
    const german = call("/faq?a=1", { "accept-language": "de" })!;
    expect(german.status).toBe(307);
    expect(german.headers.get("location")).toBe(`${ORIGIN}/de/faq?a=1`);
    // The library's own cookie survives (here it replaces an unknown value).
    const outdated = call("/faq", { "accept-language": "de", cookie: "NEXT_LOCALE=zz" })!;
    expect(outdated.headers.get("location")).toBe(`${ORIGIN}/de/faq`);
    expect(outdated.headers.get("set-cookie")).toContain("NEXT_LOCALE=de");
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
