import { describe, expect, it } from "vitest";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { projects } from "@/data/projects";
import { localized } from "@/lib/localized";
import { META_DESCRIPTION_MAX, META_DESCRIPTION_MIN, metaDescription } from "@/data/seo-meta";
import type { Locale } from "@/lib/types";

describe("metaDescription", () => {
  it("returns a text already inside the window unchanged", () => {
    const text = "a".repeat(130);
    expect(metaDescription(text)).toBe(text);
  });

  it("cuts at the last full sentence that ends inside the window", () => {
    const first = `${"Word ".repeat(26).trim()}.`; // 129 chars
    const text = `${first} ${"More ".repeat(30).trim()}.`;
    expect(metaDescription(text)).toBe(first);
  });

  it("cuts at a word break with an ellipsis when no sentence ends in the window", () => {
    const out = metaDescription("word ".repeat(60));
    expect(out.endsWith("…")).toBe(true);
    expect(out.length).toBeGreaterThanOrEqual(META_DESCRIPTION_MIN);
    expect(out.length).toBeLessThanOrEqual(META_DESCRIPTION_MAX);
  });

  it("extends a short primary text with the fallback", () => {
    const out = metaDescription("Short.", "x".repeat(130));
    expect(out.length).toBeGreaterThanOrEqual(META_DESCRIPTION_MIN);
  });

  it("treats 。 as a sentence end without a following space", () => {
    const sentence = `${"あ".repeat(130)}。`;
    expect(metaDescription(`${sentence}${"い".repeat(80)}。`)).toBe(sentence);
  });
});

describe("product page meta descriptions (WEB-025)", () => {
  const cases = projects.flatMap((p) => SUPPORTED_LOCALES.map((locale) => [p.slug, locale] as const));
  it.each(cases)("%s (%s) is 120–160 characters", (slug, locale) => {
    const project = projects.find((p) => p.slug === slug)!;
    const lang = locale as Locale;
    const out = metaDescription(localized(project.description, lang), [localized(project.short, lang), localized(project.tagline, lang)]);
    expect(out.length, out).toBeGreaterThanOrEqual(META_DESCRIPTION_MIN);
    expect(out.length, out).toBeLessThanOrEqual(META_DESCRIPTION_MAX);
  });
});
