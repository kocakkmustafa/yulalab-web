import raw from "./ostinato-lesson-counts.v1.json";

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

/** Replaces the Ostinato count placeholders; every other `{...}` is left alone. */
export function fillOstinatoCounts(value: string): string {
  return value.replace(/\{(gtrLessons|earLessons|totalLessons|gtrTests|earTests|totalTests)\}/g, (_t, key: keyof typeof OSTINATO_COUNTS) =>
    String(OSTINATO_COUNTS[key]),
  );
}
