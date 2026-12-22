import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { dateParts, formatDate, formatMoney, formatNumber, formatPercent, pluralCategory, pluralize } from "@/lib/locale-format";
import { OSTINATO_COUNTS } from "@/data/ostinato-counts";

// YL-029b: numbers, dates, money and plural forms come from one helper.

describe("plural forms", () => {
  it.each([
    [0, "zero"], [1, "one"], [2, "two"], [3, "few"], [10, "few"], [11, "many"], [99, "many"], [100, "other"], [102, "other"], [103, "few"], [1.5, "other"],
  ] as const)("ar %s -> %s", (n, cat) => expect(pluralCategory(n, "ar")).toBe(cat));

  it.each([
    [1, "one"], [2, "few"], [4, "few"], [5, "many"], [12, "many"], [14, "many"], [22, "few"], [25, "many"], [112, "many"], [1.5, "other"],
  ] as const)("pl %s -> %s", (n, cat) => expect(pluralCategory(n, "pl")).toBe(cat));

  it("pluralize picks the locale's form and falls back to other", () => {
    const ar = { zero: "z", one: "o", two: "t", few: "f", many: "m", other: "x" };
    expect([0, 1, 2, 3, 11, 100].map((n) => pluralize(n, "ar", ar))).toEqual(["z", "o", "t", "f", "m", "x"]);
    const pl = { one: "plik", few: "pliki", many: "plików", other: "pliku" };
    expect([1, 2, 5, 22].map((n) => pluralize(n, "pl", pl))).toEqual(["plik", "pliki", "plików", "pliki"]);
    expect(pluralize(5, "pl", { other: "only" })).toBe("only");
    expect(pluralize(2, "en", { one: "day", other: "days" })).toBe("days");
    expect(pluralize(2, "ja", { one: "a", other: "b" })).toBe("b");
  });
});

describe("numbers, percentages, money and dates by locale", () => {
  it.each(SUPPORTED_LOCALES)("%s: every formatter gives text and the same value back", (locale) => {
    const n = formatNumber(1225, locale);
    const p = formatPercent(0.29, locale);
    const m = formatMoney(11.99, locale, "USD");
    const d = formatDate(new Date("2026-12-22T12:00:00Z"), locale, { dateStyle: "long", timeZone: "UTC" });
    for (const s of [n, p, m, d]) expect(s.length, locale).toBeGreaterThan(0);
    // Digits are read back through the locale's own numbering system.
    const latin = (s: string) => s.replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x660)).replace(/[०-९]/g, (c) => String(c.charCodeAt(0) - 0x966));
    expect(latin(n).replace(/\D/g, ""), locale).toBe("1225");
    expect(latin(p).replace(/\D/g, ""), locale).toBe("29");
    expect(latin(m).replace(/\D/g, ""), locale).toBe("1199");
    expect(latin(d), locale).toContain("2026");
  });

  it("is written by locale, not by hand", () => {
    expect(formatNumber(1225, "en")).toBe("1,225");
    expect(formatNumber(1225, "de")).toBe("1.225");
    // bare "ar" is Latin or Arabic-Indic depending on the ICU/CLDR version
    expect(["١٬٢٢٥", "1,225"]).toContain(formatNumber(1225, "ar"));
    expect(formatPercent(0.29, "tr")).toBe("%29");
    expect(formatPercent(0.29, "de").replace(/\s/g, " ")).toBe("29 %");
    expect(formatMoney(299.99, "tr", "TRY")).toContain("299,99");
    expect(formatDate(new Date("2026-12-22T12:00:00Z"), "tr", { dateStyle: "long", timeZone: "UTC" })).toBe("22 Aralık 2026");
    expect(formatDate(new Date("2026-12-22T12:00:00Z"), "ar", { dateStyle: "long", timeZone: "UTC" })).toMatch(/ديسمبر/);
  });

  it("dateParts stays Latin so arithmetic never depends on the page locale", () => {
    const parts = dateParts(new Date("2026-12-22T12:00:00Z"), { timeZone: "UTC", year: "numeric", month: "numeric", day: "numeric" });
    expect(parts.filter((p) => p.type !== "literal").map((p) => p.value)).toEqual(["12", "22", "2026"]);
  });
});

describe("registry figures", () => {
  it("Ostinato lesson totals are the sum of the courses", () => {
    expect(OSTINATO_COUNTS.gtrLessons + OSTINATO_COUNTS.earLessons).toBe(OSTINATO_COUNTS.totalLessons);
    expect(OSTINATO_COUNTS.gtrTests + OSTINATO_COUNTS.earTests).toBe(OSTINATO_COUNTS.totalTests);
  });
});

describe("no hand-written Intl or toLocale* outside the helper", () => {
  // consent/verify routes ship inline browser scripts and cannot import; siteDate is a fixed en-CA machine format;
  // src/components/experience/** is outside this item (founder limit).
  const ALLOWED = [
    "src/lib/locale-format.ts",
    "src/lib/public-registry.ts",
    "src/app/[locale]/motion/consent/route.ts",
    "src/components/experience/",
    "src/lib/figure-match.ts", // toLocaleLowerCase for matching, not display
    "src/components/projects/LifeosDecisionDemo.tsx", // resolvedOptions().timeZone only
  ];
  function walk(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full, out);
      else if (/\.(ts|tsx)$/.test(name)) out.push(full);
    }
    return out;
  }
  it("finds none", () => {
    const root = process.cwd();
    const hits = walk(join(root, "src"))
      .map((f) => f.slice(root.length + 1))
      .filter((f) => !ALLOWED.some((a) => f.startsWith(a)))
      .filter((f) => /Intl\.(NumberFormat|DateTimeFormat|PluralRules)|\.toLocale(?:Date|Time)?String\(/.test(readFileSync(join(root, f), "utf8")));
    expect(hits).toEqual([]);
  });
});
