// YL-043: on a phone the question of the sound band is read as a line, not as a column of single words.
// Calculated from the rules and the texts of every language; a browser is not needed for the sums.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { routing } from "@/i18n/routing";

const CSS = readFileSync("src/components/experience/Experience.module.css", "utf8");
const from = CSS.indexOf("/* Phones (W1D M1): a thin full-width band");
const PHONE = CSS.slice(from, CSS.indexOf("@media (prefers-reduced-motion: reduce)", from));
const rule = (selector: string) => {
  const at = PHONE.indexOf(`\n  ${selector} {`);
  expect(at, selector).toBeGreaterThan(0);
  return PHONE.slice(at, PHONE.indexOf("}", at));
};
const px = (selector: string, pattern: RegExp) => Number(rule(selector).match(pattern)![1]);

const TEXT_SIZE = px(".soundPrompt p", /font-size: ([\d.]+)px/);
const LEAST = px(".soundPrompt p", /flex: 1 1 (\d+)px/);
const BUTTON_SIZE = px(".soundPrompt", /font-size: ([\d.]+)px/);
const BUTTON_HEIGHT = px(".soundPrompt button", /min-height: (\d+)px/);
const SPACING = 0.04 * BUTTON_SIZE; // letter-spacing in em is inherited as the length of the band
const MARK = 8, GAP = 8, SIDES = 24;

/** Plex Mono is 0.6 em wide; Chinese, Japanese and Korean signs are a full em, combining marks have no width. */
const wide = (text: string, size: number) => [...text].reduce((sum, sign) =>
  /\p{Mn}/u.test(sign) ? sum : sum + SPACING + size * (/[　-鿿가-힯＀-￯]/.test(sign) ? 1 : 0.6), 0);
const lines = (text: string, size: number, room: number) => {
  // Chinese and Japanese break between any two signs.
  const words = /[぀-鿿]/.test(text) ? [...text] : text.split(/(?<= )/);
  let count = 1, used = 0;
  for (const word of words) {
    if (used > 0 && used + wide(word.trimEnd(), size) > room) { count += 1; used = 0; }
    used += wide(word, size);
  }
  return count;
};

function band(locale: string, width: number) {
  const { soundPrompt, soundOn, soundSkip } = JSON.parse(readFileSync(`messages/${locale}.json`, "utf8")).experience.navigation;
  const inside = width - SIDES;
  const on = wide(soundOn, BUTTON_SIZE) + 24 + 2;
  const skip = wide(soundSkip, BUTTON_SIZE) + 12;
  const beside = inside - MARK - GAP - GAP - on - GAP - skip;
  const oneRow = beside >= LEAST;
  const room = oneRow ? beside : inside - MARK - GAP;
  const questionLines = lines(soundPrompt, TEXT_SIZE, room);
  const skipLines = lines(soundSkip, BUTTON_SIZE, Math.min(skip, inside - on - GAP) - 12 + 0.01);
  const question = questionLines * TEXT_SIZE * 1.25;
  const answers = Math.max(BUTTON_HEIGHT, skipLines * BUTTON_SIZE * 1.25);
  return { room, questionLines, skipLines, height: 9 + (oneRow ? Math.max(question, answers) : question + 4 + answers) };
}

describe("the sound question on a phone", () => {
  it("covers all 14 languages", () => expect(routing.locales).toHaveLength(14));

  it("lets the answers go below the question instead of pressing it together", () => {
    expect(rule(".soundPrompt")).toContain("flex-wrap: wrap;");
    expect(rule(".soundPromptAnswers")).toContain("display: flex;");
    expect(rule(".soundPrompt .soundPromptSkip")).toContain("white-space: normal;");
  });

  it("stays one row on a wide window: there the group of the answers has no box", () => {
    expect(CSS.slice(0, from)).toMatch(/\n\.soundPromptAnswers \{\s*display: contents;\s*\}/);
  });

  it.each(routing.locales.flatMap((locale) => [320, 360, 390, 430].map((width) => [locale, width] as const)))("%s at %d px: short lines, never a column of words", (locale, width) => {
    const { room, questionLines, skipLines, height } = band(locale, width);
    expect(room).toBeGreaterThanOrEqual(LEAST);
    // Three only in Japanese, whose signs are a full em wide: about eleven of them in a line.
    expect(questionLines).toBeLessThanOrEqual(locale === "ja" ? 3 : 2);
    expect(skipLines).toBeLessThanOrEqual(2);
    // The copy of the opening starts at 78 px; the content of the product card at 46 + 20 px.
    expect(height).toBeLessThan(66);
  });

  // YL-043g: the band goes on up to 1399 px. There the text of the opening ends 44 px above the edge.
  it.each(routing.locales)("%s from 768 px: one row, under the text of the opening", (locale) => {
    const { questionLines, skipLines, height } = band(locale, 768);
    expect([questionLines, skipLines]).toEqual([1, 1]);
    expect(height).toBeLessThan(44);
  });

  it("in a low window the text of the opening, which ends lower there, stands above the band while it is shown", () => {
    expect(CSS).toMatch(/@media \(max-height: 640px\) and \(min-width: 901px\) \{[^@]*\.heroCopy \{ bottom: 28px; \}/);
    const low = CSS.match(/@media \(min-width: 901px\) and \(max-width: 1399px\) and \(max-height: 640px\) \{\n([\s\S]*?)\n\}/)![1]!;
    const raised = low.match(/ \.viewport:has\(\.soundPrompt\) \.heroCopy \{ translate: 0 calc\(-(\d+)px/);
    expect(28 + Number(raised![1])).toBeGreaterThanOrEqual(44);
    expect(low, "it glides, it does not jump").toMatch(/ \.viewport \.heroCopy \{ transition: translate \d+ms/);
  });
});
