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

  // Comments stripped, so prose such as "Other languages: /x" cannot match.
  const code = (file: string) => readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
  const metadataFiles = sourceFiles(join(root, "src")).filter(
    (file) => !file.endsWith(join("i18n", "locales.ts")) && !file.endsWith(join("app", "sitemap.ts")),
  );

  it("every `alternates.languages` anywhere in src is built with localeAlternates (no hand-written map, no shorthand, no helper without x-default)", () => {
    const offenders = metadataFiles
      .filter((file) => /\balternates\b/.test(code(file)))
      // A `languages` property whose value is an object literal, a shorthand (`{ languages }`, `languages,`) or a
      // call/identifier other than localeAlternates.
      .filter((file) => /\blanguages\s*(?::\s*(?:\{|(?!localeAlternates\()[A-Za-z_$][\w$]*)|[,}])/.test(code(file)));
    expect(offenders).toEqual([]);
  });

  it("every page or layout that publishes a canonical also publishes the language alternates", () => {
    // not-found-metadata.ts is the 404 page: it must not advertise language alternates.
    const withCanonical = metadataFiles.filter(
      (file) =>
        !file.endsWith(join("lib", "not-found-metadata.ts")) &&
        /\bcanonical\s*:/.test(code(file)) &&
        /\balternates\s*:/.test(code(file)),
    );
    expect(withCanonical.length).toBeGreaterThan(20);
    const missing = withCanonical.filter((file) => !/\blanguages\s*:\s*localeAlternates\(/.test(code(file)));
    expect(missing).toEqual([]);
  });
});
