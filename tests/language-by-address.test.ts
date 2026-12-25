import { registerHooks } from "node:module";
import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from "@/i18n/locales";

// The real next-intl middleware, not a mock (see tests/own-origin-redirect.test.ts for the hook).
registerHooks({
  resolve: (specifier, context, next) => next(specifier === "next/server" ? "next/server.js" : specifier, context),
});
const { default: middleware } = await import("@/middleware");

const ORIGIN = "https://yulalab.com";
const PATHS = ["/", "/contact", "/terms", "/privacy/lifeos", "/data-request/verify", "/motion/consent", "/tr", "/tr/terms", "/de/contact", "/en", "/en/terms", "/EN/terms"];
const ask = (path: string, headers: Record<string, string> = {}) => middleware(new NextRequest(`${ORIGIN}${path}`, { headers }));
const seen = (res: Response) => [res.status, res.headers.get("location"), res.headers.get("x-middleware-rewrite"), res.headers.get("set-cookie")];

describe("the address alone decides the language", () => {
  it("English is the language of an address without one", () => {
    expect(DEFAULT_LOCALE).toBe("en");
    expect(ask("/contact").headers.get("x-middleware-rewrite")).toBe(`${ORIGIN}/en/contact`);
  });

  it("the browser's language and a saved choice change nothing, and nothing is saved", () => {
    for (const path of PATHS) {
      const plain = seen(ask(path));
      expect(plain[3], path).toBeNull();
      for (const locale of SUPPORTED_LOCALES) {
        expect(seen(ask(path, { "accept-language": locale })), `${path} ${locale}`).toEqual(plain);
        expect(seen(ask(path, { cookie: `NEXT_LOCALE=${locale}`, "accept-language": "tr" })), `${path} cookie ${locale}`).toEqual(plain);
      }
    }
  });

  it("no address asks for the browser's language", () => {
    const real = Headers.prototype.get;
    const asked: string[] = [];
    Headers.prototype.get = function (name: string) {
      asked.push(name.toLowerCase());
      return real.call(this, name);
    };
    try {
      for (const path of PATHS) ask(path, { "accept-language": "tr" });
    } finally {
      Headers.prototype.get = real;
    }
    expect(asked).toContain("host"); // the count itself works
    expect(asked).not.toContain("accept-language");
  });

  it("the prefixed English address leads to the one English address, in one step", () => {
    for (const [from, to] of [["/en", "/"], ["/en/", "/"], ["/en/terms", "/terms"], ["/EN/terms", "/terms"]]) {
      const res = ask(from);
      expect([res.status, res.headers.get("location")], from).toEqual([307, `${ORIGIN}${to}`]);
    }
    expect(ask("/en//example.org").status).toBe(400);
  });

  it("Turkish has its own address, like the other languages", () => {
    for (const path of ["/tr", "/tr/terms", "/de/contact"]) {
      const res = ask(path);
      expect([res.status, res.headers.get("location")], path).toEqual([200, null]);
    }
  });
});
