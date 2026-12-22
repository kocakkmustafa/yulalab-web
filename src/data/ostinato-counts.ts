import raw from "./ostinato-lesson-counts.v1.json";
import { pluralize, type PluralCategory } from "@/lib/locale-format";

/**
 * Single source of Ostinato's lesson and test counts (WEB-161). The JSON is a
 * versioned copy of the Ostinato repo's generated `content/meta/lesson_counts.v1.json`
 * (provenance: `ostinato-lesson-counts.source.json`; refresh steps:
 * `docs/operations/ostinato-lesson-counts.md`). Totals are summed here; the
 * source file has no total field.
 */
export const OSTINATO_COUNTS = {
  gtrLessons: raw.courses.gtr.lessons,
  earLessons: raw.courses.ear.lessons,
  totalLessons: raw.courses.gtr.lessons + raw.courses.ear.lessons,
  gtrTests: raw.courses.gtr.tests,
  earTests: raw.courses.ear.tests,
  totalTests: raw.courses.gtr.tests + raw.courses.ear.tests,
} as const;

/** Placeholder names written as `{name}` in site copy and in the 14 catalogues. */
export const OSTINATO_COUNT_TOKENS = Object.keys(OSTINATO_COUNTS) as (keyof typeof OSTINATO_COUNTS)[];

const TOKENS = "gtrLessons|earLessons|totalLessons|gtrTests|earTests|totalTests";
const PLURAL_OPEN = new RegExp(`\\{(${TOKENS}),\\s*plural,`, "g");
const CATEGORIES = new Set<string>(["zero", "one", "two", "few", "many", "other"]);

/** Reads `{...}` starting at `start` (which is the opening brace); returns the inside and the index after the closing brace. */
function readBraces(value: string, start: number): { inner: string; end: number } {
  let depth = 0;
  for (let i = start; i < value.length; i += 1) {
    if (value[i] === "{") depth += 1;
    else if (value[i] === "}" && (depth -= 1) === 0) return { inner: value.slice(start + 1, i), end: i + 1 };
  }
  throw new Error(`Unbalanced braces in count text: ${value}`);
}

/**
 * ICU-style plural for a count token, written `{totalLessons, plural, one {# lesson} other {# lessons}}`
 * (YL-024b5). The branch is chosen with `pluralize` (`src/lib/locale-format.ts`), so it follows the page
 * language's own plural rules; `#` becomes the number. Only the categories the language needs are written;
 * `other` is required.
 */
function resolvePlurals(value: string, locale: string, counts: Record<string, number>): string {
  let out = "";
  let last = 0;
  PLURAL_OPEN.lastIndex = 0;
  for (let m = PLURAL_OPEN.exec(value); m; m = PLURAL_OPEN.exec(value)) {
    const count = counts[m[1]];
    const forms: Partial<Record<PluralCategory, string>> = {};
    let i = m.index + m[0].length;
    for (;;) {
      while (/\s/.test(value[i] ?? "")) i += 1;
      if (value[i] === "}") break;
      const selector = /^[a-z]+/.exec(value.slice(i))?.[0] ?? "";
      if (!CATEGORIES.has(selector)) throw new Error(`Unknown plural category in count text: ${value}`);
      i += selector.length;
      while (/\s/.test(value[i] ?? "")) i += 1;
      const { inner, end } = readBraces(value, i);
      forms[selector as PluralCategory] = inner;
      i = end;
    }
    if (forms.other === undefined) throw new Error(`Plural without "other" in count text: ${value}`);
    out += value.slice(last, m.index) + pluralize(count, locale, forms as typeof forms & { other: string }).replaceAll("#", String(count));
    last = i + 1;
    PLURAL_OPEN.lastIndex = last;
  }
  return out + value.slice(last);
}

/**
 * Replaces the Ostinato count placeholders; every other `{...}` is left alone. A plural block
 * (`{totalLessons, plural, ...}`) is resolved for `locale`. `counts` is for tests, to try other numbers.
 */
export function fillOstinatoCountsFor(value: string, locale: string, counts: Record<string, number> = OSTINATO_COUNTS): string {
  return resolvePlurals(value, locale, counts).replace(new RegExp(`\\{(${TOKENS})\\}`, "g"), (_t, key: string) =>
    String(counts[key]),
  );
}

/** Same for English text, without a page language (one argument, safe in `.map`). */
export function fillOstinatoCounts(value: string): string {
  return fillOstinatoCountsFor(value, "en");
}
