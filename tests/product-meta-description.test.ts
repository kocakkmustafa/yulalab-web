import { describe, expect, it } from "vitest";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { projects } from "@/data/projects";
import { localized } from "@/lib/localized";
import {
  META_DESCRIPTION_DENSE_MIN,
  META_DESCRIPTION_FLOOR,
  META_DESCRIPTION_MAX,
  META_DESCRIPTION_MIN,
  isDenseScript,
  metaDescription,
} from "@/data/seo-meta";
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

describe("metaDescription whole sentences and no repetition (WEB-090)", () => {
  it("prefers whole sentences below the window over an ellipsis cut", () => {
    const a = "First sentence about the product that is of a sensible length.";
    const b = "Second one that adds a little more detail about the same thing.";
    const long = `A very long third sentence ${"with many many words ".repeat(12)}that goes on.`;
    const out = metaDescription(`${a} ${b} ${long}`);
    expect(out).toBe(`${a} ${b}`);
    expect(out).not.toContain("…");
  });

  it("does not split on a decimal point or a version number", () => {
    const text = `Version 2.0 of the app ships today and adds ${"a lot of useful things ".repeat(3)}for everyone. Second sentence.`;
    expect(text.length).toBeGreaterThan(META_DESCRIPTION_MIN);
    expect(text.length).toBeLessThanOrEqual(META_DESCRIPTION_MAX);
    // Cut to the first sentence only if "2.0" were mistaken for an end; the sentence must stay whole.
    expect(metaDescription(`${text} ${"Trailing words ".repeat(8)}here.`)).toBe(text);
  });

  it("treats the Devanagari danda and the Arabic question mark as sentence ends", () => {
    const first = `${"नमस्ते दुनिया ".repeat(8).trim()}।`;
    const out = metaDescription(`${first} ${"और अधिक शब्द ".repeat(20).trim()}।`);
    expect(out).toBe(first);
  });

  it("extends dense-script text with new sentences only, never with one it already says", () => {
    const own = "Braavolabsは、小規模なチームのためのOSです。";
    const out = metaDescription(own, ["Braavolabsは、小規模なチームのためのOSです。", "チャット、コード、スケジュールタスク、そしてAIカンパニー。"]);
    expect(out).toBe("Braavolabsは、小規模なチームのためのOSです。チャット、コード、スケジュールタスク、そしてAIカンパニー。");
    expect(out.match(/Braavolabs/g)).toHaveLength(1);
  });

  it("skips a fallback sentence that mostly repeats the text", () => {
    const own = "LifeOS keeps your records on your device and needs no account to start.";
    const out = metaDescription(own, ["Records stay on your device and no account is needed.", "A calm place for health, money and learning."]);
    expect(out).toContain("A calm place for health, money and learning.");
    expect(out).not.toContain("Records stay on your device");
  });
});

describe("product page meta descriptions (WEB-025, WEB-090)", () => {
  const cases = projects.flatMap((p) => SUPPORTED_LOCALES.map((locale) => [p.slug, locale] as const));
  const build = (slug: string, locale: string) => {
    const project = projects.find((p) => p.slug === slug)!;
    const lang = locale as Locale;
    return metaDescription(localized(project.description, lang), [localized(project.short, lang), localized(project.tagline, lang)]);
  };

  it.each(cases)("%s (%s) fits the window and ends on a whole sentence", (slug, locale) => {
    const out = build(slug, locale);
    const floor = isDenseScript(out) ? META_DESCRIPTION_DENSE_MIN : META_DESCRIPTION_FLOOR;
    expect(out.length, out).toBeGreaterThanOrEqual(floor);
    expect(out.length, out).toBeLessThanOrEqual(META_DESCRIPTION_MAX);
    expect(out.endsWith("…"), out).toBe(false);
  });

  it.each(cases)("%s (%s) never states the same sentence twice", (slug, locale) => {
    const out = build(slug, locale);
    const parts = out.split(/(?<=[。！？.!?।])\s*/).map((s) => s.trim()).filter(Boolean);
    expect(new Set(parts).size, out).toBe(parts.length);
  });

  it.each(["ja", "zh-Hans"] as const)("%s keeps the short-sentence fix: no sentence of the description repeats in the snippet", (locale) => {
    const out = build("lifeos", locale);
    expect(out.split("无需账户").length - 1, out).toBeLessThanOrEqual(1);
    expect(out.split("アカウントは不要です").length - 1, out).toBeLessThanOrEqual(1);
  });
});
