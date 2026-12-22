/**
 * YL-073: marks that say "still to be written". Published legal text never contains one: no square brackets of any
 * script, no TODO. Used by the check of the next notice and by `scripts/verify-translations.ts`, which runs in the build.
 */
const OPEN_MARK = /[[\]［］【】〔〕]|\b(?:TODO|TBD|FIXME)\b/u;

export const hasOpenMark = (value: string): boolean => OPEN_MARK.test(value);
