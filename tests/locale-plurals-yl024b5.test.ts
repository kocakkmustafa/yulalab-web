import { describe, expect, it } from "vitest";
import { createTranslator } from "next-intl";
import { fillOstinatoCountsFor } from "@/data/ostinato-counts";
import { pluralCategory } from "@/lib/locale-format";
import ar from "../messages/ar.json";
import pl from "../messages/pl.json";
import contentAr from "../messages/content-ar.json";
import contentPl from "../messages/content-pl.json";

/**
 * YL-024b5: counts next to a noun are ICU plurals in Arabic and Polish, so the
 * noun stays right when the number crosses a plural border (pl 285, ar 300).
 */
const counts = (n: number) => ({ gtrLessons: n, earLessons: n, totalLessons: n });
const fill = (value: string, locale: string, n: number) => fillOstinatoCountsFor(value, locale, counts(n));

describe("Polish lessons (one / few / many)", () => {
  const title = pl.product.ostinato.pitch3Title;
  const body = pl.product.ostinato.a1Body;
  it.each([
    [1, "one", "1 lekcja"],
    [2, "few", "2 lekcje"],
    [4, "few", "4 lekcje"],
    [5, "many", "5 lekcji"],
    [12, "many", "12 lekcji"],
    [22, "few", "22 lekcje"],
    [25, "many", "25 lekcji"],
    [283, "few", "283 lekcje"],
    [285, "many", "285 lekcji"],
  ])("%i is %s", (n, category, expected) => {
    expect(pluralCategory(n, "pl")).toBe(category);
    expect(fill(title, "pl", n)).toBe(`Gitara i trening słuchu: ${expected}.`);
  });
  it("uses the accusative where the sentence has an object", () => {
    expect(fill(body, "pl", 1)).toContain("ma 1 lekcję:");
    expect(fill(body, "pl", 3)).toContain("ma 3 lekcje:");
    expect(fill(body, "pl", 285)).toContain("ma 285 lekcji:");
    expect(fill(body, "pl", 285)).not.toMatch(/[{}]/);
  });
});

describe("Arabic lessons (zero / one / two / few / many / other)", () => {
  const title = ar.product.ostinato.pitch3Title;
  it.each([
    [0, "zero", "0 دروس"],
    [1, "one", "درس واحد"],
    [2, "two", "درسان"],
    [3, "few", "3 دروس"],
    [10, "few", "10 دروس"],
    [11, "many", "11 درسًا"],
    [99, "many", "99 درسًا"],
    [100, "other", "100 درس"],
    [300, "other", "300 درس"],
    [285, "many", "285 درسًا"],
  ])("%i is %s", (n, category, expected) => {
    expect(pluralCategory(n, "ar")).toBe(category);
    expect(fill(title, "ar", n)).toBe(`الجيتار وتدريب الأذن: ${expected}.`);
  });
  it("keeps the preposition inside the form", () => {
    const body = ar.product.ostinato.pitch3Body;
    expect(fill(body, "ar", 1)).toContain("بدرس واحد");
    expect(fill(body, "ar", 2)).toContain("بدرسين");
    expect(fill(body, "ar", 5)).toContain("بـ 5 دروس");
    expect(fill(body, "ar", 300)).toContain("بـ 300 درس ");
  });
});

describe("no fixed noun is left next to a lesson count", () => {
  it("in ar and pl catalogues", () => {
    const texts = (o: unknown): string[] =>
      typeof o === "string" ? [o] : o && typeof o === "object" ? Object.values(o).flatMap(texts) : [];
    for (const s of [...texts(ar), ...texts(contentAr)]) expect(s).not.toMatch(/\{\w+Lessons\} درسًا/);
    for (const s of [...texts(pl), ...texts(contentPl)]) expect(s).not.toMatch(/\{\w+Lessons\} lekcj/);
  });
  it("every plural block names the number in each form except the worded one and two", () => {
    const texts = (o: unknown): string[] =>
      typeof o === "string" ? [o] : o && typeof o === "object" ? Object.values(o).flatMap(texts) : [];
    let blocks = 0;
    for (const s of [...texts(ar), ...texts(contentAr), ...texts(pl), ...texts(contentPl)]) {
      for (const m of s.matchAll(/\{\w+, plural,((?:[^{}]|\{[^{}]*\})*)\}/g)) {
        for (const f of m[1].matchAll(/(\w+) \{([^{}]*)\}/g)) {
          blocks += 1;
          if (f[1] === "one" || f[1] === "two") continue;
          expect(f[2], `${f[1]} form without the number: ${s.slice(0, 50)}`).toContain("#");
        }
      }
    }
    expect(blocks).toBeGreaterThan(40);
  });
  it("the real catalogues render the number at 3 and above in the page language's rules", () => {
    for (const [msgs, locale] of [[ar.product.ostinato, "ar"], [pl.product.ostinato, "pl"]] as const) {
      for (const key of ["pitch3Title", "pitch3Body", "a1Body"] as const) {
        for (const n of [3, 5, 11, 22, 100, 285]) expect(fill(msgs[key], locale, n), `${locale} ${key} ${n}`).toContain(String(n));
      }
    }
  });
  it("content files resolve to the right form at the real and at border numbers", () => {
    for (const [content, locale] of [[contentAr, "ar"], [contentPl, "pl"]] as const) {
      for (const [key, value] of Object.entries(content as Record<string, string>)) {
        if (!/\{\w+Lessons[},]/.test(value)) continue;
        for (const n of [1, 2, 5, 22, 100, 285]) {
          const out = fill(value, locale, n);
          expect(out, `${locale} ${key.slice(0, 30)} ${n}`).not.toMatch(/[{}#]/);
        }
      }
    }
  });
});

describe("ICU plurals in the message files (next-intl)", () => {
  const t = (locale: "ar", ns: string) =>
    createTranslator({ locale, messages: ar as never, namespace: ns } as never) as unknown as (k: string, v: object) => string;
  it.each([
    [0, "عرض 0 منتجات"],
    [1, "عرض منتج واحد"],
    [2, "عرض منتجين"],
    [3, "عرض 3 منتجات"],
    [7, "عرض 7 منتجات"],
    [11, "عرض 11 منتجًا"],
    [100, "عرض 100 منتج"],
  ])("projectsIndex.showing %i", (n, expected) => {
    expect(t("ar", "projectsIndex")("showing", { count: n })).toBe(expected);
  });
  it.each([
    [1, "يضم السجل منتجًا واحدًا؛"],
    [2, "يضم السجل منتجين؛"],
    [7, "يضم السجل 7 منتجات؛"],
    [11, "يضم السجل 11 منتجًا؛"],
    [100, "يضم السجل 100 منتج؛"],
  ])("whyYula.s2Body %i", (n, expected) => {
    const out = t("ar", "whyYula")("s2Body", { records: n });
    expect(out).toContain(expected);
    expect(out).toMatch(/الأرقام مشتقة، لا مكتوبة يدويًا\.$/);
  });
  it.each([
    [1, "يضم السجل ادعاءً واحدًا."],
    [2, "يضم السجل ادعاءين."],
    [5, "يضم السجل 5 ادعاءات."],
    [20, "يضم السجل 20 ادعاءً."],
    [300, "يضم السجل 300 ادعاء."],
  ])("whyYula.s3Body %i", (n, expected) => {
    expect(t("ar", "whyYula")("s3Body", { claims: n })).toContain(expected);
  });
});
