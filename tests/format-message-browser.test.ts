// YL-041: the small formatter of the browser says the same as the full one of next-intl, for every text it gets.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { _createCache, _createIntlFormatters, createTranslator } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import nextConfig from "../next.config.mjs";
import { CLIENT_MESSAGE_PATHS, pickMessages, SEGMENT_MESSAGE_PATHS, SHELL_MESSAGE_PATHS } from "@/i18n/client-namespaces";
import formatInBrowser from "@/i18n/format-message.browser";
import { SUPPORTED_LOCALES, type Locale } from "@/i18n/locales";
import { otherLanguageData } from "./helpers/other-language-data";

type Values = Record<string, string | number>;
const texts = (value: unknown, at = ""): [string, string][] =>
  typeof value === "string" ? [[at, value]]
    : value && typeof value === "object" ? Object.entries(value).flatMap(([k, v]) => texts(v, at ? `${at}.${k}` : k)) : [];
const ALL = [...new Set<string>([...CLIENT_MESSAGE_PATHS, ...SHELL_MESSAGE_PATHS, ...Object.values(SEGMENT_MESSAGE_PATHS).flat()])];
const browserTexts = (locale: Locale) =>
  texts(pickMessages(JSON.parse(readFileSync(`messages/${locale}.json`, "utf8")), ALL));

const full = (locale: string, message: string, values?: Values) =>
  createTranslator({ locale, messages: { text: message }, timeZone: "UTC", onError: (error) => { throw error; } })("text", values);
// The very object next-intl hands to its formatter.
const formatters = _createIntlFormatters(_createCache());
const small = (locale: string, message: string, values?: Values) => formatInBrowser("text", message, values, { locale, formatters });

describe.each(SUPPORTED_LOCALES)("texts of the browser in %s", (locale) => {
  it("read the same in the browser as on the server", () => {
    let filled = 0;
    for (const [key, message] of browserTexts(locale)) {
      if (!/[{}<>]/.test(message)) {
        expect(small(locale, message), key).toBe(full(locale, message));
        // The same text called with values: both read the quotes of the syntax then.
        expect(small(locale, message, { x: 1 }), key).toBe(full(locale, message, { x: 1 }));
        continue;
      }
      filled += 1;
      const names = [...new Set([...message.matchAll(/\{\s*([\w-]+)\s*[,}]/g)].map((m) => m[1]))];
      for (const value of ["O'Neil <b> {x} #", "", 0, 1, 2, 3, 5, 11, 21, 100, 1234.5, 1_000_000]) {
        const plural = names.find((name) => new RegExp(`\\{\\s*${name}\\s*,`).test(message));
        if (plural && typeof value === "string") continue;
        const values = Object.fromEntries(names.map((name) => [name, value]));
        expect(small(locale, message, values), `${key} ${value}`).toBe(full(locale, message, values));
      }
    }
    expect(filled).toBeGreaterThan(10);
  });
});

// YL-088: the server's text and that of a browser whose language data gives the plain "ar" other digits.
describe("a browser with other language data", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each(SUPPORTED_LOCALES)("writes the counts of the server in %s", (locale) => {
    const counted = browserTexts(locale).filter(([, message]) => message.includes("{"));
    expect(counted.length).toBeGreaterThan(0);
    const counts = [0, 1, 2, 3, 7, 11, 21, 100, 1234.5];
    const fill = (message: string, n: number) =>
      Object.fromEntries([...message.matchAll(/\{\s*([\w-]+)\s*[,}]/g)].map((m) => [m[1], n]));
    const server = counted.map(([, message]) => counts.map((n) => full(locale, message, fill(message, n))));
    otherLanguageData();
    const browser = { locale, formatters: _createIntlFormatters(_createCache()) };
    expect(browser.formatters.getNumberFormat("ar").format(7)).toBe("٧");
    expect(counted.map(([key, message]) => counts.map((n) => formatInBrowser(key, message, fill(message, n), browser)))).toEqual(server);
  });
});

describe("syntax", () => {
  const plural = "{n, plural, =0 {none} one {# item of {who}} other {# items of {who}}}, it''s all";
  it.each([0, 1, 2, 1500])("plural with an exact form, a number sign and a second gap: %s", (n) => {
    for (const locale of SUPPORTED_LOCALES) expect(small(locale, plural, { n, who: "Ada" })).toBe(full(locale, plural, { n, who: "Ada" }));
  });

  it("refuses what it cannot do instead of showing something wrong", () => {
    for (const message of ["{n, number}", "{g, select, a {x} other {y}}", "<b>x</b>", "'{'x", "{n", "x}", "{n, plural, one {x}}"]) {
      expect(() => small("en", message, { n: 5, g: "a" }), message).toThrow();
    }
    expect(() => small("en", "Hello {name}", { other: 1 })).toThrow();
    expect(() => formatInBrowser("text", { nested: "x" }, undefined, { locale: "en", formatters })).toThrow();
  });
});

describe("where it is used", () => {
  it("only in the browser files; the server keeps the full formatter", () => {
    const alias = (nextConfig as { turbopack?: { resolveAlias?: Record<string, unknown> } }).turbopack?.resolveAlias?.["use-intl/format-message"];
    expect(alias).toEqual({ browser: "./src/i18n/format-message.browser.ts" });
    expect(existsSync("src/i18n/format-message.browser.ts")).toBe(true);
    // The name next-intl asks for: gone or renamed with an update, the alias would silently do nothing.
    const core = readdirSync("node_modules/.pnpm").find((d) => d.startsWith("use-intl@"))!;
    const dist = path.join("node_modules/.pnpm", core, "node_modules/use-intl/dist/esm/production");
    expect(readdirSync(dist).some((f) => f.endsWith(".js") && readFileSync(path.join(dist, f), "utf8").includes('from"use-intl/format-message"'))).toBe(true);
  });

  it("no component asks for texts with elements inside, which it cannot fill", () => {
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true })
      .flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(dir, e.name)] : []));
    const client = files("src").filter((f) => /^\s*["']use client["']/m.test(readFileSync(f, "utf8").slice(0, 600)));
    expect(client.length).toBeGreaterThan(20);
    expect(client.filter((f) => /\b\w+\.(rich|markup)\(/.test(readFileSync(f, "utf8")))).toEqual([]);
  });
});
