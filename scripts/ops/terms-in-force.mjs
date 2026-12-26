/**
 * The terms in force, and whether a build shows them. Section 13 of the terms: a significant change is announced at least 30
 * days before it applies. `src/lib/legal-text.ts` holds that for the texts behind the switch; this holds it for every word of
 * the page, whatever the switch says, by reading the finished page.
 *
 * `terms-in-force-texts.json`:
 *   texts    the terms as people have them today, line by line, 14 languages
 *   updated  their day; frame: the words above them: link, label, title, "Last updated"
 *   changes  what a build may show differently without a first day, per language `[from, to]`; each has its reason (`why`) and class:
 *            `words` (the same rights and duties), `fact` (a fact beside them), `better` (to the advantage of people),
 *            `corrected` (the sentence is more exact, and nobody loses a right by it)
 *   next     fingerprint of the terms behind the switch as they were read last (tests/terms-in-force.test.tsx)
 *
 * A significant change has no class here: it goes through `legal-text.json` with a note that says `wait` and gets its day in
 * `terms-starts.ts`. The page keeps the earlier terms below, also after that day, so nothing changes here until the next significant
 * change: then `texts` becomes the terms that apply at that time and `changes` becomes empty, in the same commit.
 *
 * What it does not judge: whether a class is right (a reader does), whether people were told, and the words of new terms (`next` and
 * `legal-text.ts` hold those).
 *
 * Read by the guard of a production deploy (scripts/cloudflare-profile.mjs) and by tests/terms-in-force.test.tsx.
 */
import { readFileSync } from "node:fs";

export const TERMS = JSON.parse(readFileSync(new URL("./terms-in-force-texts.json", import.meta.url), "utf8"));
export const CLASSES = ["words", "fact", "better", "corrected"];

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decoded = (value) => value.replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));/gi, (all, hex, dec, name) =>
  hex ? String.fromCodePoint(parseInt(hex, 16)) : dec ? String.fromCodePoint(Number(dec)) : ENTITIES[name] ?? all);
const BLOCK = /<br\s*\/?>|<\/?(?:p|div|li|ul|ol|h[1-6]|section|aside|summary|details|td|th|tr|dt|dd|dl|header|footer|nav|main|article|table|button|label|form)\b[^>]*>/gi;

/** What a reader sees, one line per block. */
export const linesOf = (html) => html
  .replace(/<!--[\s\S]*?-->/g, "")
  .replace(/<(script|style|svg)\b[\s\S]*?<\/\1>/gi, "")
  .replace(BLOCK, "\n")
  .replace(/<[^>]+>/g, "")
  .split("\n").map((line) => decoded(line).replace(/\s+/g, " ").trim()).filter(Boolean);

/** Takes the one element with this mark out of the page: `[the page without it, the element]`; `null` when it is not there once. */
function without(html, tag, mark) {
  const opens = [...html.matchAll(new RegExp(`<${tag}\\b[^>]*>`, "gi"))].filter(([open]) => open.includes(mark));
  if (opens.length !== 1) return null;
  const start = opens[0].index;
  let depth = 0;
  for (const { 0: found, index } of html.slice(start).matchAll(new RegExp(`</?${tag}\\b[^>]*>`, "gi"))) {
    depth += found.startsWith("</") ? -1 : 1;
    if (depth === 0) return [html.slice(0, start) + html.slice(start + index + found.length), html.slice(start, start + index + found.length)];
  }
  return null;
}

/** The terms a page without a first day has to show, or the reason why the list itself is wrong. */
export function expectedTerms(locale, terms = TERMS) {
  const problems = [];
  let text = terms.texts[locale]?.join("\n") ?? "";
  if (!text) problems.push("no text in the list");
  for (const { id, kind, why, all, texts } of terms.changes) {
    const [from, to] = all ?? texts?.[locale] ?? [];
    if (!CLASSES.includes(kind)) problems.push(`${id}: ${kind} is no class of the list; a significant change needs its first day`);
    else if (!why) problems.push(`${id}: no reason`);
    else if (!from || to === undefined) problems.push(`${id}: not in this language`);
    else if (all ? !text.includes(from) : text.split(from).length !== 2) problems.push(`${id}: its sentence is not there${all ? "" : " once"}`);
    else text = text.replaceAll(from, () => to);
  }
  return { lines: text.split("\n"), problems };
}

const firstDifference = (seen, wanted) => {
  const at = wanted.findIndex((line, index) => line !== seen[index]);
  const line = at === -1 ? seen[wanted.length] : seen[at] ?? `(missing) ${wanted[at]}`;
  const other = at === -1 ? "" : wanted[at];
  if (line === undefined) return null;
  // From the first letter that differs, a few words before it.
  let letter = 0;
  while (letter < line.length && line[letter] === other[letter]) letter += 1;
  return JSON.stringify(line.slice(Math.max(0, letter - 40), letter + 80));
};

// Words that stand in the page but that a reader does not see, or sees struck out.
const UNSEEN = /<(?:del|s|strike|iframe|template|noscript)\b|<[^>]*\s(?:hidden(?=[\s=>"])|style="[^"]*(?:display:\s*none|visibility:\s*hidden))/i;
const realDay = (day) => { const at = new Date(`${day}T00:00:00Z`); return !Number.isNaN(at.getTime()) && at.toISOString().startsWith(day); };

/** What is wrong with one finished page of the terms; empty when it shows the terms in force, or new ones with their first day. */
export function termsPageProblems(html, locale, terms = TERMS) {
  const { lines: wanted, problems } = expectedTerms(locale, terms);
  if (problems.length) return problems;
  // A finished page has its <main>; a page rendered alone in a test is the whole of it.
  const whole = html.includes("<main") ? html.match(/<main\b[^>]*>([\s\S]*)<\/main>/i)?.[1] : html;
  if (!whole) return ["the page was not found"];
  // The list "What changed" is not part of the terms; the published page has none, so it comes only with new terms or a change above.
  const lists = whole.split('aria-labelledby="what-changed-terms"').length - 1;
  let page = lists ? without(whole, "aside", 'aria-labelledby="what-changed-terms"')?.[0] : whole;
  if (!page) return ["more than one list of changes"];
  if (UNSEEN.test(page)) return ["words that a reader does not see, or sees struck out"];
  const [marked, kept] = [page.includes("data-terms-start"), page.includes("data-earlier-terms")];
  if (marked !== kept) return ["new terms need both: their first day and the earlier terms"];
  if (lists && !marked && !terms.changes.length) return ["a list of changes, but no new terms"];
  let seen;
  if (marked) {
    const start = without(page, "p", "data-terms-start=");
    const earlier = start && without(start[0], "details", "data-earlier-terms");
    if (!earlier) return ["the first day or the earlier terms were not found once"];
    page = earlier[0];
    const day = /data-terms-start="(\d{4}-\d{2}-\d{2})"/.exec(start[1])?.[1];
    if (!day || !realDay(day) || !linesOf(start[1]).join(" ").includes(day)) return ["the first day is not readable"];
    seen = linesOf(earlier[1]).slice(1); // without the line that opens them
  }
  const lines = linesOf(page);
  const frame = lines.slice(0, terms.frame[locale].length).map((line) => line.replace(/\d{4}-\d{2}-\d{2}$/, "DAY"));
  const around = firstDifference(frame, terms.frame[locale]);
  const day = /\d{4}-\d{2}-\d{2}$/.exec(lines[frame.length - 1] ?? "")?.[0];
  if (around) return [`other words above the terms: ${around}`];
  if (seen && !firstDifference(lines.slice(frame.length), wanted)) return ["a first day, but no new terms"];
  if (!seen && !terms.changes.length && day !== terms.updated) return ["another day than that of the terms in force"];
  const difference = firstDifference(seen ?? lines.slice(frame.length), wanted);
  if (!difference) return [];
  return [seen ? `the earlier terms are not the ones in force: ${difference}` : `differs from the terms in force and has no first day: ${difference}`];
}

/** The same question for all languages; `page(locale)` gives the finished page or `null`. One line per problem, with its languages. */
export function termsProblems(page, locales, terms = TERMS) {
  const found = new Map();
  for (const locale of locales) {
    const html = page(locale);
    for (const problem of html ? termsPageProblems(html, locale, terms) : ["no finished page"]) {
      const [what, sample] = problem.split(/: (?=")/);
      const entry = found.get(what) ?? { locales: [], sample };
      entry.locales.push(locale);
      found.set(what, entry);
    }
  }
  return [...found].map(([what, { locales: where, sample }]) => `terms (${where.join(", ")}): ${what}${sample ? `: ${sample}` : ""}`);
}

/** The `<main>` of a page the guard lets through, for the made-up builds of the tests and of cut-over-rehearse.mjs. */
export function sampleTermsPage(locale) {
  const lines = (texts) => texts.map((line) => `<p>${line.replace(/DAY$/, TERMS.updated).replaceAll("&", "&amp;").replaceAll("support@yulalab.com", '<a href="mailto:support@yulalab.com">$&</a>')}</p>`).join("");
  return `<main id="main-content">${lines(TERMS.frame[locale])}${lines(expectedTerms(locale).lines)}</main>`;
}
