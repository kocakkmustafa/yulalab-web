/**
 * YL-MOVE1: `wrangler.production.jsonc` with the two switches of the full version, also while the commit of the plainer version is the newest
 * one of main (docs/operations/plainer-version.md). A made-up build of the tests is a full one, so its file has to be that too.
 */
export const asFullVersion = (file: string) =>
  file.replace(/^[ \t]*"NEXT_PUBLIC_W8_EXPERIENCE": "0",?[ \t]*\n/m, "").replace('"NEXT_PUBLIC_JOURNEY_PAGES": "0"', '"NEXT_PUBLIC_JOURNEY_PAGES": "1"');

export const asPlainerVersion = (file: string) =>
  asFullVersion(file).replace(/^([ \t]*)"NEXT_PUBLIC_JOURNEY_PAGES": "1"/m, '$1"NEXT_PUBLIC_W8_EXPERIENCE": "0",\n$1"NEXT_PUBLIC_JOURNEY_PAGES": "0"');
