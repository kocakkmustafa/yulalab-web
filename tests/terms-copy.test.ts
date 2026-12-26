import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { copiesReport, copyVerdict } from "../scripts/ops/terms-copy.mjs";
import { sampleTermsPage, TERMS } from "../scripts/ops/terms-in-force.mjs";

/** Invented copies of the page of the terms; nothing here asks a server. */
const copy = (locale: string, change = (html: string) => html) =>
  change(`<!DOCTYPE html><html class="x" lang="${locale}" dir="ltr"><head><title>T</title></head><body><header>Menu</header>${sampleTermsPage(locale)}<footer>More</footer></body></html>`);
const swap = (from: string | RegExp, to: string) => (html: string) => {
  const after = html.replace(from, () => to);
  expect(after).not.toBe(html);
  return after;
};

describe("a saved copy of the terms", () => {
  it.each(SUPPORTED_LOCALES)("%s: the same", (locale) => {
    expect(copyVerdict(copy(locale))).toEqual({ verdict: "SAME", why: `the terms of ${TERMS.updated}`, locale });
  });

  it.each<[string, (html: string) => string, RegExp]>([
    ["another word", swap("covers all five", "covers all six"), /covers all six/],
    ["a paragraph more", swap("</main>", "<p>A made-up fee applies.</p></main>"), /A made-up fee applies/],
    ["another day", swap(TERMS.updated, "2099-01-05"), /another day/],
    ["a list of changes", swap("<main id=\"main-content\">", '<main id="main-content"><aside aria-labelledby="what-changed-terms">Made up</aside>'), /list of changes/],
  ])("different, with the difference: %s", (_name, change, why) => {
    expect(copyVerdict(copy("en", change))).toEqual({ verdict: "DIFFERENT", why: expect.stringMatching(why), locale: "en" });
  });

  it.each<[string, string, RegExp]>([
    ["an empty file", " \n", /empty/],
    ["a packed file", "\u001f�\u0008", /no readable text/],
    ["no whole page", sampleTermsPage("en"), /names no language/],
    ["a language that is not in the list", copy("en", swap('lang="en"', 'lang="nl"')), /language nl/],
    ["a page that was cut off", copy("en").slice(0, -400), /missing or cut off/],
    ["another page", '<html lang="en"><body><main><h1>Not found</h1></main></body></html>', /not the page of the terms/],
    ["the page of another language", copy("de", swap('lang="de"', 'lang="en"')), /not the page of the terms/],
    ["new terms with a first day", copy("en", swap("</main>", '<p data-terms-start="2099-02-05">2099-02-05</p></main>')), /already shows new terms/],
    ["words nobody sees", copy("en", swap("</main>", "<p hidden>x</p></main>")), /does not see/],
  ])("not decided: %s", (_name, html, why) => {
    expect(copyVerdict(html)).toMatchObject({ verdict: "NOT DECIDED", why: expect.stringMatching(why) });
  });

  it("is compared with the published terms, not with what a new build may show", () => {
    const terms = { ...TERMS, changes: [{ id: "x", kind: "words", why: "x", all: ["covers all five", "covers all six"] }] };
    expect(copyVerdict(copy("en"), terms).verdict).toBe("SAME");
    expect(copyVerdict(copy("en", swap(TERMS.updated, "2099-01-05")), terms).verdict).toBe("DIFFERENT");
  });

  it("several copies: one line each, the languages without a verdict, and the worst one decides", () => {
    const files: Record<string, string> = { "a.html": copy("tr"), "b.html": copy("en"), "c.html": "", "d.html": copy("en", swap("covers all five", "covers all six")) };
    const report = (...names: string[]) => copiesReport(names, (name: string) => {
      if (!(name in files)) throw Object.assign(new Error("gone"), { code: "ENOENT" });
      return files[name];
    });
    expect(report("a.html", "b.html")).toEqual({
      lines: [`SAME · tr · a.html · the terms of ${TERMS.updated}`, `SAME · en · b.html · the terms of ${TERMS.updated}`, `no verdict for: ${Object.keys(TERMS.texts).filter((one: string) => one !== "tr" && one !== "en").join(", ")}`],
      code: 0,
    });
    expect(report("a.html", "c.html").code).toBe(2);
    expect(report("a.html", "x.html")).toMatchObject({ code: 2, lines: expect.arrayContaining([expect.stringContaining("ENOENT")]) });
    expect(report("c.html", "d.html").code).toBe(1);
    expect(report().code).toBe(2);
  });
});

describe("the command", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "terms-copy-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  it("reads the file and ends with the number of the verdict", () => {
    const file = path.join(dir, "terms.html");
    writeFileSync(file, copy("en", swap("covers all five", "covers all six")));
    const { status, stdout } = spawnSync(process.execPath, ["scripts/ops/terms-copy.mjs", file], { cwd: path.resolve(import.meta.dirname, ".."), encoding: "utf8" });
    expect(stdout).toContain("DIFFERENT · en · terms.html · ");
    expect(status).toBe(1);
    const gone = spawnSync(process.execPath, ["scripts/ops/terms-copy.mjs", path.join(dir, "gone.html")], { cwd: path.resolve(import.meta.dirname, ".."), encoding: "utf8" });
    expect([gone.status, gone.stdout.includes("NOT DECIDED · ? · gone.html")]).toEqual([2, true]);
  }, 60_000);
});
