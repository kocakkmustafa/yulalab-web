// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { cleanup, render, waitFor } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LanguageLine } from "@/components/layout/LanguageLine";
import { LINE_ID, LINE_SCRIPT, privateLanguageLine } from "@/i18n/language-line";
import { SAVED_LANGUAGE_SCRIPT } from "@/i18n/saved-language";

// What the component puts into the page as a script, in its order. The scripts themselves: tests/language-line.test.ts.
const put: string[] = [];
const speaks = (...languages: string[]) => vi.spyOn(navigator, "languages", "get").mockReturnValue(languages);
beforeEach(() => {
  put.length = 0;
  document.documentElement.removeAttribute("style");
  vi.spyOn(document.body, "append").mockImplementation((...nodes) => void put.push(...nodes.map((node) => (node as HTMLElement).textContent!)));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("the texts of the line come only for a browser whose first language is not English", async () => {
  speaks("en-GB", "de");
  render(<LanguageLine />);
  await import("@/i18n/language-line");
  await new Promise((done) => setTimeout(done, 20));
  expect(put).toEqual([SAVED_LANGUAGE_SCRIPT]);
});

it("another browser gets both scripts, the saved choice first", async () => {
  speaks("de-DE", "en");
  render(<LanguageLine />);
  await waitFor(() => expect(put).toEqual([SAVED_LANGUAGE_SCRIPT, LINE_SCRIPT]));
});

it("a line that has been filled is not filled again", async () => {
  expect(LINE_SCRIPT.indexOf('n.dataset.read=""')).toBeGreaterThan(0);
  expect(LINE_SCRIPT.indexOf('n.dataset.read=""')).toBeLessThan(LINE_SCRIPT.indexOf("NEXT_LOCALE"));
  speaks("de-DE");
  const { container } = render(<LanguageLine />);
  container.querySelector<HTMLElement>(`#${LINE_ID}`)!.dataset.read = "";
  await new Promise((done) => setTimeout(done, 20));
  expect(put).toEqual([SAVED_LANGUAGE_SCRIPT]);
});

it("a page that is already moving to the chosen language is left alone", () => {
  speaks("en");
  document.documentElement.style.visibility = "hidden";
  render(<LanguageLine />);
  expect(put).toEqual([]);
});

it("the page holds the empty, hidden line and none of its texts", () => {
  expect(renderToString(<LanguageLine />)).toBe(`<nav id="${LINE_ID}" hidden=""><a class="focusable"></a><button type="button" class="focusable">×</button></nav>`);
});

it("a hidden line is not shown by the rule that lays it out, on the site and on the private pages", () => {
  const rule = new RegExp(`#${LINE_ID}\\[hidden\\] \\{\\s*display: ?none;`);
  expect(readFileSync("src/components/layout/language-line.css", "utf8")).toMatch(rule);
  expect(privateLanguageLine("en", "").styles).toMatch(rule);
});
