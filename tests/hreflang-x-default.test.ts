import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_LOCALE, SUPPORTED_LOCALES, localeAlternates, localePath } from "@/i18n/locales";
import { routing } from "@/i18n/routing";

const root = join(__dirname, "..");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return /\.(ts|tsx)$/.test(name) ? [full] : [];
  });
}

describe("in-page hreflang carries x-default (WEB-090)", () => {
  it("DEFAULT_LOCALE is the routing default", () => {
    expect(DEFAULT_LOCALE).toBe(routing.defaultLocale);
  });

  it.each(["/", "/privacy", "/projects/lifeos", "/notes/some-note"])("localeAlternates(%s) lists every locale and x-default = the default locale's URL", (path) => {
    const languages = localeAlternates(path);
    expect(Object.keys(languages).sort()).toEqual([...SUPPORTED_LOCALES, "x-default"].sort());
    expect(languages["x-default"]).toBe(localePath(DEFAULT_LOCALE, path));
    expect(languages["x-default"]).toBe(languages[routing.defaultLocale]);
  });

  it("every page and layout that publishes `languages` builds it with localeAlternates (no hand-written map without x-default)", () => {
    const offenders = sourceFiles(join(root, "src", "app"))
      .filter((file) => /languages:/.test(readFileSync(file, "utf8")))
      // A value that is an object literal or a call/identifier other than localeAlternates (prose such as
      // "Other languages: /x" in a comment starts with neither).
      .filter((file) => /languages:\s*(?:\{|(?!localeAlternates\()[A-Za-z_$][\w$]*)/.test(readFileSync(file, "utf8")))
      .filter((file) => !file.endsWith(join("app", "sitemap.ts")));
    expect(offenders).toEqual([]);
  });
});
