// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { LanguageLineLate } from "@/components/layout/LanguageLineLate";
import { LINE_ID, LINE_SCRIPT, privateLanguageLine } from "@/i18n/language-line";

// A script of the page runs in the page's own world: what it does is read from the page.
const ran = () => (document.documentElement.dataset.ran ?? "").split(" ").filter(Boolean);
const says = (word: string) => `document.documentElement.dataset.ran += " ${word}"`;
const page = (mark: string) => {
  document.documentElement.dataset.ran = "";
  document.body.innerHTML = `<nav id="${LINE_ID}" ${mark} hidden></nav><script>${says("another")}</script><script data-language="">${says("saved")}</script><script data-language="">${says("line")}</script><div id="root"></div>`;
  render(<LanguageLineLate />, { container: document.getElementById("root")! });
};
afterEach(cleanup);

it("a page drawn whole by React: the two scripts of the language run then, in their order, and leave nothing behind", () => {
  page("");
  expect(ran()).toEqual(["saved", "line"]);
  expect(document.querySelectorAll("script")).toHaveLength(3);
});

it("every other page: the line's script has run and left its mark, so nothing runs twice", () => {
  page('data-read=""');
  expect(ran()).toEqual([]);
  expect(LINE_SCRIPT.indexOf('n.dataset.read=""')).toBeGreaterThan(0);
  expect(LINE_SCRIPT.indexOf('n.dataset.read=""')).toBeLessThan(LINE_SCRIPT.indexOf("NEXT_LOCALE"));
});

it("a hidden line is not shown by the rule that lays it out, on the site and on the private pages", () => {
  const rule = new RegExp(`#${LINE_ID}\\[hidden\\] \\{\\s*display: ?none;`);
  expect(readFileSync("src/components/layout/language-line.css", "utf8")).toMatch(rule);
  expect(privateLanguageLine("en", "").styles).toMatch(rule);
});
