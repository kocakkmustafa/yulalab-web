/**
 * By hand: does a saved copy of the published page /terms hold the terms of `terms-in-force-texts.json`? It reads files, it asks no server.
 *
 *   node scripts/ops/terms-copy.mjs <file.html> [more files]
 *
 * One line per file: SAME, DIFFERENT with the first difference, or NOT DECIDED with the reason. The language is the one the copy names in
 * its <html lang>. Save the answer of the server as it came, not the page a browser has worked on.
 * It compares the words in the main part of the page: not what stands outside it, where links lead, or what a style sheet hides.
 * The last line names the languages without a verdict. Ends with 0 when every copy given is the same, 1 when one is different, 2 when none is different but one was not decided.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { linesOf, TERMS, termsPageProblems } from "./terms-in-force.mjs";

/** Answers of the guard that say nothing about the words. */
const UNCLEAR = /^(?:words that a reader does not see|the page was not found|more than one list of changes)/;
const undecided = (why, locale) => ({ verdict: "NOT DECIDED", why, locale });

/** The verdict on one saved page: `{ verdict, why, locale }`. */
export function copyVerdict(html, terms = TERMS) {
  if (!html.trim()) return undecided("the file is empty");
  if (html.includes("�") || html.includes("\0")) return undecided("the file is no readable text (saved packed, or damaged)");
  const lang = /<html\b[^>]*\slang="([^"]+)"/i.exec(html)?.[1];
  if (!lang) return undecided("the file names no language, so it is no whole page");
  const locale = Object.keys(terms.texts).find((one) => one.toLowerCase() === lang.toLowerCase());
  if (!locale) return undecided(`the language ${lang} is not in the list`);
  const main = /<main\b[^>]*>([\s\S]*)<\/main>/i.exec(html)?.[1];
  if (!main) return undecided("the main part of the page is missing or cut off", locale);
  // The title of the page: the third line above the terms. An error page or another page has none.
  if (!linesOf(main).includes(terms.frame[locale][2])) return undecided("this is not the page of the terms", locale);
  if (/data-terms-start|data-earlier-terms/.test(main)) return undecided("the page already shows new terms with a first day", locale);
  // The published page is compared with the terms themselves, without what a new build may show differently.
  const [problem] = termsPageProblems(html, locale, { ...terms, changes: [] });
  if (!problem) return { verdict: "SAME", why: `the terms of ${terms.updated}`, locale };
  return UNCLEAR.test(problem) ? undecided(problem, locale) : { verdict: "DIFFERENT", why: problem, locale };
}

/** The lines to print and the number to end with. `read(file)` gives the text of a file. */
export function copiesReport(files, read, terms = TERMS) {
  const seen = files.map((file) => {
    try {
      return { file, ...copyVerdict(read(file), terms) };
    } catch (error) {
      return { file, ...undecided(`the file cannot be read (${error.code ?? error.message})`) };
    }
  });
  const missing = Object.keys(terms.texts).filter((locale) => !seen.some((one) => one.locale === locale && one.verdict !== "NOT DECIDED"));
  const lines = seen.map(({ file, locale, verdict, why }) => `${verdict} · ${locale ?? "?"} · ${path.basename(file)} · ${why}`);
  if (missing.length) lines.push(`no verdict for: ${missing.join(", ")}`);
  const has = (verdict) => seen.some((one) => one.verdict === verdict);
  return { lines, code: has("DIFFERENT") ? 1 : has("NOT DECIDED") || !seen.length ? 2 : 0 };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const files = process.argv.slice(2);
  if (!files.length) console.error("node scripts/ops/terms-copy.mjs <saved page.html> [more files]");
  const { lines, code } = copiesReport(files, (file) => readFileSync(file, "utf8"));
  console.log(lines.join("\n"));
  process.exitCode = code;
}
