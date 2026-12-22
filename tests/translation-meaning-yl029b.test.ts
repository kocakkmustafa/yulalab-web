import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SUPPORTED_LOCALES } from "@/i18n/locales";

// YL-029b: what a machine can check about each language against the Turkish and English source.
// Wording and style are not judged here; doubts are listed in the receipt.

const OTHER = SUPPORTED_LOCALES.filter((l) => l !== "tr" && l !== "en");
const read = (f: string): unknown => JSON.parse(readFileSync(join(process.cwd(), "messages", `${f}.json`), "utf8"));
function flat(o: unknown, p = "", out: Record<string, string> = {}): Record<string, string> {
  for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
    if (typeof v === "string") out[p + k] = v;
    else flat(v, `${p}${k}.`, out);
  }
  return out;
}
const en = flat(read("en"));
const tr = flat(read("tr"));
const ui: Record<string, Record<string, string>> = Object.fromEntries(SUPPORTED_LOCALES.map((l) => [l, flat(read(l))]));
const content: Record<string, Record<string, string>> = Object.fromEntries(OTHER.map((l) => [l, read(`content-${l}`) as Record<string, string>]));

const toLatinDigits = (s: string) =>
  s.replace(/٫/g, ".").replace(/٬/g, ",").replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0))
    .replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x966)).replace(/[０-９]/g, (d) => String(d.charCodeAt(0) - 0xff10))
    .replace(/[\u00a0\u202f]/g, " ");
/** An ICU plural block counts as its one argument: `{n, plural, one {# a} other {# b}}` is `{n}` (YL-024b5). */
const collapsePlurals = (s: string) => s.replace(/\{(\w+),\s*plural,(?:[^{}]|\{[^{}]*\})*\}/g, "{$1}");
const placeholders = (s: string) => (collapsePlurals(s).match(/\{[^}]+\}/g) ?? []).sort();
const numbers = (s: string) =>
  (toLatinDigits(collapsePlurals(s)).replace(/\b\d+-?D\b/g, " ").replace(/\{[^}]+\}/g, " ").replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, " $1 $2 $3 ").match(/\d+(?:[.,]\d+)*/g) ?? [])
    .map((x) => x.replace(/[.,](?=\d{3}\b)/g, "").replace(/[.,]/g, ".")); // thousands separators go, decimals stay
const links = (s: string) => s.match(/https?:\/\/[^\s)"'<>]+[^\s)"'<>.,;:]|[\w.+-]+@[\w-]+\.[\w.]*[a-z]/g) ?? [];
function missing(src: string[], tgt: string[]): string[] {
  const t = [...tgt];
  return src.filter((x) => { const i = t.indexOf(x); if (i < 0) return true; t.splice(i, 1); return false; });
}
/**
 * Numbers must survive. A source number may be spelled out in words ("1 call" -> "استدعاء واحد", "level 1" -> "first level"),
 * which is only accepted for 1-9 and only when the target has no different number in its place.
 */
function numberProblem(src: string, tgt: string): string | null {
  const miss = missing(numbers(src), numbers(tgt));
  const extra = missing(numbers(tgt), numbers(src));
  // an invented number above 19 (months and "teens" such as 10代 are written as numbers in some languages) next to a source that has numbers is a change, not a spelled-out word
  if (numbers(src).length && extra.some((n) => Number(n) > 19)) return `added ${extra}`;
  if (!miss.length) return null;
  if (miss.some((n) => Number(n) > 9)) return `missing ${miss}`;
  return extra.length ? `changed ${miss} -> ${extra}` : null;
}

const SCRIPT = {
  arabic: /[؀-ۿ]/, kana: /[぀-ヿ]/, han: /[一-鿿]/, hangul: /[가-힯]/, devanagari: /[ऀ-ॿ]/, cyrillic: /[Ѐ-ӿ]/,
};
const OWN: Partial<Record<string, (keyof typeof SCRIPT)[]>> = { ar: ["arabic"], ja: ["kana", "han"], "zh-Hans": ["han"], ko: ["hangul", "han"], hi: ["devanagari"] };
/** Proper names that keep their Turkish spelling in every language. */
const TURKISH_NAMES = /Farkı|Türkiye|Türkçe|İstanbul|Yeşilay|Kişisel|Kurumu|Başkanlığı|İletişim/;
const turkishOnly =/[ğışİĞŞ]/; // none of the other 12 languages use these letters
function leak(text: string, locale: string): string | null {
  const own = OWN[locale] ?? [];
  for (const [name, re] of Object.entries(SCRIPT)) if (!own.includes(name as keyof typeof SCRIPT) && re.test(text)) return `${name} script`;
  const stripped = text.replace(/[\p{L}-]*[ğışİĞŞ][\p{L}-]*/gu, (w) => (TURKISH_NAMES.test(w) ? "" : w));
  if (turkishOnly.test(stripped) && locale !== "tr") return `Turkish letters: ${stripped.match(/[\p{L}-]*[ğışİĞŞ][\p{L}-]*/u)?.[0]}`;
  return null;
}
/** Text that is plainly an English sentence (three or more lowercase Latin words). */
const sentence = (s: string) => (s.match(/\b[a-z]{2,}\b/g) ?? []).length >= 3;

describe.each(OTHER)("%s against the English source", (locale) => {
  const ours = ui[locale];
  const theirs = content[locale];

  it("UI messages: same keys, no empty text, same placeholders, links and numbers", () => {
    const problems: string[] = [];
    for (const [key, source] of Object.entries(en)) {
      const text = ours[key];
      if (text === undefined) { problems.push(`${key}: missing`); continue; }
      if (source.trim() && !text.trim()) problems.push(`${key}: empty`);
      if (placeholders(source).join() !== placeholders(text).join()) problems.push(`${key}: placeholders`);
      const lm = missing(links(source), links(text));
      if (lm.length) problems.push(`${key}: links ${lm}`);
      const np = numberProblem(source, text);
      if (np) problems.push(`${key}: ${np}`);
    }
    expect(problems).toEqual([]);
  });

  it("content texts: same placeholders, links and numbers as their English key", () => {
    const problems: string[] = [];
    for (const [source, text] of Object.entries(theirs)) {
      if (!text.trim()) problems.push(`empty: ${source.slice(0, 60)}`);
      if (placeholders(source).join() !== placeholders(text).join()) problems.push(`placeholders: ${source.slice(0, 60)}`);
      const lm = missing(links(source), links(text));
      if (lm.length) problems.push(`links ${lm}: ${source.slice(0, 60)}`);
      const np = numberProblem(source, text);
      if (np) problems.push(`${np}: ${source.slice(0, 60)}`);
    }
    expect(problems).toEqual([]);
  });

  it("no text in a foreign script or with Turkish-only letters; own script present in sentences", () => {
    const problems: string[] = [];
    const all = [...Object.entries(ours).map(([k, v]) => [k, v, en[k] ?? ""]), ...Object.entries(theirs).map(([k, v]) => [k.slice(0, 50), v, k])];
    for (const [key, text, source] of all) {
      const l = leak(text, locale);
      if (l) problems.push(`${key}: ${l}`);
      const own = OWN[locale];
      if (own && sentence(source) && !own.some((s) => SCRIPT[s].test(text))) problems.push(`${key}: no ${own[0]} text`);
    }
    expect(problems).toEqual([]);
  });
});

describe("limits that must read the same in all 14 languages", () => {
  const products = ["ostinato"]; // the four research products carry no trial text since YL-024b6
  it.each(SUPPORTED_LOCALES)("%s: the 14-day trial is stated for every store product", (locale) => {
    for (const p of products) {
      const m = (ui[locale] as Record<string, string>);
      expect(numbers(m[`product.${p}.r3v`]), `${locale} ${p}.r3v`).toContain("14");
      expect(numbers(m[`product.${p}.note`]), `${locale} ${p}.note`).toContain("14");
    }
  });
  it("Turkish and English sources agree on the same numbers (the source of truth for the checks above)", () => {
    const problems = Object.keys(en).filter((k) => tr[k] !== undefined && numberProblem(en[k], tr[k]) !== null);
    // Real source drift is listed, not hidden: it must be empty, or each entry explained in the receipt.
    expect(problems).toEqual([]);
  });
  it("no language states a money amount the registry does not hold", () => {
    // src/data/product-showcase.ts STORE_APP_PRICE (founder decision K6): USD outside Türkiye, TRY in tr
    const allowed: Record<string, string[]> = { USD: ["0", "11.99", "69.99"], TRY: ["0", "299.99", "1499.99"] };
    const money = /(\$|US\$|USD|₺|TL|TRY)\s?(\d[\d.,]*)|(\d[\d.,]*)\s?(\$|USD|₺|TL|TRY)/g;
    const bad: string[] = [];
    const texts = [...SUPPORTED_LOCALES.flatMap((l) => Object.entries(ui[l])), ...OTHER.flatMap((l) => Object.entries(content[l]))];
    for (const [key, text] of texts) {
      for (const m of toLatinDigits(text).matchAll(money)) {
        const amount = (m[2] ?? m[3]).replace(/[.,]$/, "").replace(/[.,](?=\d{3}\b)/g, "").replace(/,/, ".");
        const currency = /\$|USD/.test(m[1] ?? m[4]) ? "USD" : "TRY";
        if (!allowed[currency].includes(amount)) bad.push(`${key.slice(0, 50)}: ${m[0]}`);
      }
    }
    expect(bad).toEqual([]);
  });
});
