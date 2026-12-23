#!/usr/bin/env node
/**
 * YL-110: is `public/.well-known/security.txt` renewed in time? tests/security-txt.test.ts asks the same, but tests run only
 * on a change; this one is asked by a daily timer (.github/workflows/renewal-watch.yml), so the day also turns red when nobody
 * works on the site. Reads one file of the checkout: no network, no secret. docs/operations/maintenance.md
 *
 *   node scripts/ops/renewal-watch.mjs [file]      exit 0 in time, 1 renew it now; without a file: the one of this checkout
 */
import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const FILE = "public/.well-known/security.txt";
/** Days before the end on which the check turns red: the same number as in tests/security-txt.test.ts. */
export const RENEW_DAYS = 42;

/** `{ red, line }` for the text of the file on this day. A date that cannot be read is red. */
export function renewal(text, now = new Date()) {
  // Every line that means to be this field counts, however it is written: a second one must not hide behind a good one.
  const dates = [...text.matchAll(/^[ \t]*expires[ \t]*:(.*)$/gim)].map((m) => m[1].trim());
  const end = dates.length === 1 && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(dates[0]) ? Date.parse(dates[0]) : NaN;
  // The second question: 30 February would be read as 1 March.
  if (Number.isNaN(end) || new Date(end).toISOString().slice(0, 10) !== dates[0].slice(0, 10)) return { red: true, line: `${FILE}: no single Expires date that can be read` };
  const left = Math.floor((end - now.getTime()) / 86_400_000);
  const day = dates[0].slice(0, 10);
  if (left < 0) return { red: true, line: `${FILE}: ENDED on ${day}; renew it now` };
  if (left < RENEW_DAYS) return { red: true, line: `${FILE}: ends on ${day}, ${left} days left; renew it (docs/operations/maintenance.md, "Renewal")` };
  return { red: false, line: `${FILE}: ends on ${day}, ${left} days left` };
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const { red, line } = renewal(readFileSync(process.argv[2] ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..", FILE), "utf8"));
  console.log(red ? `::error::${line}` : line);
  process.exitCode = red ? 1 : 0;
}
