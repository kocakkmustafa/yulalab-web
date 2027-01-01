import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { OSTINATO_COUNTS, fillOstinatoCounts, fillOstinatoCountsFor } from "@/data/ostinato-counts";
import { productShowcase } from "@/data/product-showcase";
import { ostinato } from "@/data/projects/ostinato";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { text } from "@/lib/localized";

// WEB-161: Ostinato's lesson and test counts come from one versioned copy of the
// Ostinato repo's generated file. This guard keeps every visible count derived
// from it, keeps hand-typed counts out of the 14 catalogues, and checks the
// copy's shape. It never reads the network; refresh steps are in
// docs/operations/ostinato-lesson-counts.md.
const ROOT = process.cwd();
const COPY_PATH = join(ROOT, "src", "data", "ostinato-lesson-counts.v1.json");
const SOURCE_PATH = join(ROOT, "src", "data", "ostinato-lesson-counts.source.json");
const copyBytes = readFileSync(COPY_PATH);
const copy = JSON.parse(copyBytes.toString("utf8")) as {
  courses: Record<"gtr" | "ear", { lessons: number; tests: number }>;
};

const C = OSTINATO_COUNTS;
// The copy does not carry the free lessons per course: their one source is the provenance record beside it. The texts
// write them as digits; the last block of this file compares every one of them with that record.
const FREE = (JSON.parse(readFileSync(SOURCE_PATH, "utf8")) as { freeLessons: Record<"gtr" | "ear", number> }).freeLessons;
const HAND_WRITTEN_OK = new Set([FREE.gtr, FREE.ear]);
const DERIVED = new Set<number>([C.gtrLessons, C.earLessons, C.totalLessons]);
// WEB-173: the hand-typed check no longer compares with today's counts (a refreshed copy would
// let the old number pass). Any number in count-bearing copy must be a placeholder, a free-lesson
// count in HAND_WRITTEN_OK, or a single digit.
// Numbers in the same strings that are not lesson counts: 14-day trial, tempo range 40%-120%.
// (The proposed bare "39/24/<10" rule fails on these two on today's copy, so they are named.)
const NON_LESSON_OK = new Set([14, 40, 120]);
const isHandTypedCount = (n: number): boolean => !HAND_WRITTEN_OK.has(n) && !NON_LESSON_OK.has(n) && n >= 10;

type Catalogue = Record<string, unknown>;
const uiOstinato = (locale: string): Record<string, string> =>
  (JSON.parse(readFileSync(join(ROOT, "messages", `${locale}.json`), "utf8")) as { product: { ostinato: Record<string, string> } })
    .product.ostinato;
const content = (locale: string): Record<string, string> =>
  JSON.parse(readFileSync(join(ROOT, "messages", `content-${locale}.json`), "utf8")) as Catalogue as Record<string, string>;

/** Every Ostinato string that carries a lesson count, as [id, tr, en] sources. */
const SOURCES: [string, string, string][] = [
  ["short", ostinato.short.tr, ostinato.short.en],
  ["description", ostinato.description.tr, ostinato.description.en],
  ...ostinato.features.map((f, i): [string, string, string] => [`features[${i}]`, f.description.tr, f.description.en]),
].filter(([, tr, en]) => /\{(gtr|ear|total)Lessons\}/.test(tr + en)) as [string, string, string][];

const standaloneCount = /(?<![\d.,])(\d{1,4})(?![\d])/g;
const numbersIn = (value: string): number[] => [...value.matchAll(standaloneCount)].map((m) => Number(m[1]));

describe("Ostinato lesson counts: the copy (c)", () => {
  it("has the expected fields with whole, positive numbers", () => {
    for (const course of ["gtr", "ear"] as const) {
      for (const field of ["lessons", "tests"] as const) {
        const value = copy.courses?.[course]?.[field];
        expect(Number.isInteger(value), `courses.${course}.${field}`).toBe(true);
        expect(value, `courses.${course}.${field}`).toBeGreaterThan(0);
      }
    }
  });

  it("derives totals by summing the two courses", () => {
    expect(C.totalLessons).toBe(copy.courses.gtr.lessons + copy.courses.ear.lessons);
    expect(C.totalTests).toBe(copy.courses.gtr.tests + copy.courses.ear.tests);
  });

  it("has a provenance record that names the Ostinato commit and matches the copy bytes", () => {
    const source = JSON.parse(readFileSync(SOURCE_PATH, "utf8")) as Record<string, string>;
    for (const field of ["repository", "branch", "path", "commit", "copiedOn", "copySha256", "storeVersionBasis"]) {
      expect(source[field], field).toBeTruthy();
    }
    expect(source.storeVersionBasis).toMatch(/[0-9a-f]{40}/);
    // The sentence must restate the copy: its four numbers and the day it was copied.
    const { gtr, ear } = copy.courses;
    expect(source.storeVersionBasis).toContain(
      `${gtr.lessons} guitar and ${ear.lessons} ear lesson files (plus ${gtr.tests} and ${ear.tests} test files)`,
    );
    expect(source.storeVersionBasis).toContain(source.copiedOn);
    expect(source.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(source.copiedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(source.copySha256).toBe(createHash("sha256").update(copyBytes).digest("hex"));
  });
});

describe("Ostinato lesson counts: visible numbers follow the copy (a)", () => {
  it("has sources to check", () => {
    expect(SOURCES.length).toBeGreaterThanOrEqual(3);
  });

  it.each(SOURCES)("%s: tr and en are written with placeholders, not digits", (_id, tr, en) => {
    for (const value of [tr, en]) {
      for (const n of numbersIn(value)) expect(isHandTypedCount(n), `hand-typed ${n}`).toBe(false);
    }
  });

  it.each(SOURCES)("%s: the rendered text states the copy's numbers in all 14 locales", (_id, tr, en) => {
    const tokens = (value: string) => [...value.matchAll(/\{(\w+Lessons)[},]/g)].map((m) => m[1]).sort();
    for (const locale of SUPPORTED_LOCALES) {
      const rendered = text(locale, tr, en);
      expect(rendered, locale).not.toMatch(/\{\w+\}/);
      const catalogue = locale === "tr" ? tr : locale === "en" ? en : (content(locale)[en] ?? "");
      expect(tokens(catalogue), `${locale} placeholders`).toEqual(tokens(en));
      for (const n of numbersIn(rendered)) {
        expect(DERIVED.has(n) || HAND_WRITTEN_OK.has(n) || n < 10, `${locale}: ${n}`).toBe(true);
      }
    }
  });

  it("en and tr sentences carry exactly the copy's numbers", () => {
    const en = fillOstinatoCounts(ostinato.description.en);
    const tr = fillOstinatoCounts(ostinato.description.tr);
    expect(Number(/(\d+) lessons across four levels/.exec(en)![1])).toBe(copy.courses.gtr.lessons);
    expect(Number(/(\d+) lessons across two levels/.exec(en)![1])).toBe(copy.courses.ear.lessons);
    expect(Number(/(\d+) lessons in total/.exec(fillOstinatoCounts(ostinato.short.en))![1])).toBe(
      copy.courses.gtr.lessons + copy.courses.ear.lessons,
    );
    expect(Number(/dört seviyede (\d+) dersle/.exec(tr)![1])).toBe(copy.courses.gtr.lessons);
    expect(Number(/iki seviyede (\d+) dersle/.exec(tr)![1])).toBe(copy.courses.ear.lessons);
    expect(Number(/toplam (\d+) ders/.exec(fillOstinatoCounts(ostinato.short.tr))![1])).toBe(
      copy.courses.gtr.lessons + copy.courses.ear.lessons,
    );
  });

  it("the interface strings render the copy's numbers in all 14 locales", () => {
    for (const locale of SUPPORTED_LOCALES) {
      const o = uiOstinato(locale);
      const rendered = fillOstinatoCountsFor(`${o.pitch3Title} ${o.pitch3Body} ${o.a1Body}`, locale);
      expect(rendered, locale).not.toMatch(/\{\w+\}/);
      for (const n of [C.gtrLessons, C.earLessons, C.totalLessons]) expect(numbersIn(rendered), locale).toContain(n);
    }
  });
});

describe("Ostinato lesson counts: no hand-typed counts in the 14 catalogues (b)", () => {
  const LOCALES = [...SUPPORTED_LOCALES];

  it.each(LOCALES)("%s: interface strings use placeholders", (locale) => {
    const o = uiOstinato(locale);
    expect(o.pitch3Title, locale).toMatch(/\{totalLessons[},]/);
    expect(o.pitch3Body, locale).toMatch(/\{gtrLessons[},]/);
    expect(o.pitch3Body, locale).toMatch(/\{earLessons[},]/);
    expect(o.a1Body, locale).toMatch(/\{gtrLessons[},]/);
    expect(o.a1Body, locale).toMatch(/\{earLessons[},]/);
    for (const [key, value] of Object.entries(o)) {
      if (!/guitar|gitar|lesson|ders|Lesson/i.test(key + value) && !/\{\w+Lessons[},]/.test(value)) continue;
      for (const n of numbersIn(value)) {
        expect(isHandTypedCount(n), `${locale}.product.ostinato.${key}: hand-typed ${n}`).toBe(false);
      }
    }
  });

  it.each(LOCALES.filter((l) => l !== "tr" && l !== "en"))("%s: content catalogue has placeholder keys and values", (locale) => {
    const cat = content(locale);
    const wanted = [ostinato.short.en, ostinato.description.en, ...ostinato.features.map((f) => f.description.en)].filter((s) =>
      /\{\w+Lessons\}/.test(s),
    );
    expect(wanted.length).toBeGreaterThanOrEqual(3);
    for (const en of wanted) expect(en in cat, `${locale}: key missing: ${en.slice(0, 50)}`).toBe(true);
    for (const [key, value] of Object.entries(cat)) {
      if (!/guitar|ear training/i.test(key) || !/lesson/i.test(key)) continue;
      for (const n of [...numbersIn(key), ...numbersIn(value)]) {
        expect(isHandTypedCount(n), `${locale}: hand-typed ${n} in "${key.slice(0, 50)}"`).toBe(false);
      }
    }
  });
});

// YL-090, 32: "Guitar level 1 (39 lessons) ... ear training level 1 (24 lessons)". Every text names guitar first.
describe("Ostinato free lessons: every text states the numbers of the one source (d)", () => {
  const stated = (value: string): number[] => [...value.matchAll(/[(（](\d+)[^)）]*[)）]/g)].map((m) => Number(m[1]));
  /** Every { tr, en } pair with such a number, wherever it stands in the two data files. */
  const pairs: { tr: string; en: string }[] = [];
  const collect = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    const { tr, en } = node as { tr?: unknown; en?: unknown };
    if (typeof tr === "string" && typeof en === "string") {
      if (/\(\d+ lessons\)/.test(en)) pairs.push({ tr, en });
    } else for (const child of Object.values(node)) collect(child);
  };
  collect(ostinato);
  collect(productShowcase.ostinato);

  it("finds the texts", () => {
    // The card and the "Free part" text no longer state numbers (agreed words); the long description and the help text do.
    expect(pairs.length).toBeGreaterThanOrEqual(2);
  });

  it.each([...SUPPORTED_LOCALES])("%s", (locale) => {
    const o = uiOstinato(locale);
    for (const key of ["a2Body", "r1v"]) expect(stated(o[key]), key).toEqual([FREE.gtr, FREE.ear]);
    for (const { tr, en } of pairs) {
      const wanted = /ear training level 1/i.test(en) ? [FREE.gtr, FREE.ear] : [FREE.gtr];
      expect(stated(locale === "tr" ? tr : locale === "en" ? en : (content(locale)[en] ?? "")), en.slice(0, 60)).toEqual(wanted);
    }
  });
});
