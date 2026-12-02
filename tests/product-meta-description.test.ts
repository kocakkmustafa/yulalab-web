import { describe, expect, it } from "vitest";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { projects } from "@/data/projects";
import { localized } from "@/lib/localized";
import {
  META_DESCRIPTION_DENSE_FLOOR,
  META_DESCRIPTION_DENSE_MAX,
  META_DESCRIPTION_MAX,
  META_DESCRIPTION_MIN,
  isDenseScript,
  metaDescription,
  metaWindow,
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
    // Dense window: 50–90 characters.
    const sentence = `${"あ".repeat(60)}。`;
    expect(metaDescription(`${sentence}${"い".repeat(40)}。`)).toBe(sentence);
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
    const win = metaWindow(out);
    expect(out.length, out).toBeGreaterThanOrEqual(win.floor);
    expect(out.length, out).toBeLessThanOrEqual(win.max);
    expect(out.endsWith("…"), out).toBe(false);
  });

  // Review of PR #167: Google shows ≈80–100 Han/kana/Hangul characters, so zh/ja/ko stop at 90, not 160.
  it.each(cases.filter(([, locale]) => ["ja", "zh-Hans", "ko"].includes(locale)))("%s (%s) stays within the dense-script width", (slug, locale) => {
    const out = build(slug, locale);
    expect(isDenseScript(out)).toBe(true);
    expect(out.length, out).toBeLessThanOrEqual(META_DESCRIPTION_DENSE_MAX);
    expect(out.length, out).toBeGreaterThanOrEqual(META_DESCRIPTION_DENSE_FLOOR);
  });

  it("measures Hangul in the dense window, not the Latin one", () => {
    const korean = "Lissom은 다섯 개의 텍스트 요가 코스를 제공합니다. 카메라는 꺼져 있습니다. 짧은 연습으로 움직이는 습관을 만드세요. 계정이 필요 없습니다. 일부 강의는 무료입니다.";
    expect(metaWindow(korean).max).toBe(META_DESCRIPTION_DENSE_MAX);
    expect(metaDescription(korean).length).toBeLessThanOrEqual(META_DESCRIPTION_DENSE_MAX);
  });

  it("prefers the product's short summary over an ellipsis when the opening sentence is too long", () => {
    const long = `${"Long opening sentence that never stops ".repeat(6)}here.`;
    const out = metaDescription(long, ["A short purpose-written summary of the product for search.", "Build your practice step by step, one lesson at a time."]);
    expect(out.startsWith("A short purpose-written summary")).toBe(true);
    expect(out.endsWith("…")).toBe(false);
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
