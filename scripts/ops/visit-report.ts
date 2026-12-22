/**
 * YL-079: visits per day in Istanbul, event and product (docs/operations/visit-count.md). Reads only.
 *   pnpm exec tsx scripts/ops/visit-report.ts
 * Needs YULA_REPORT_DATABASE_URL, a login that may read the whole table `attributions` (the login of the site may only
 * write it), and YULA_DATABASE_SCHEMA. Prints no address, no session value and no error text.
 */
import { readVisits } from "../../src/server/attribution";
import { getPool, resetPool } from "../../src/server/db";
import { errorName, sqlState } from "../../src/server/error-report";

async function main() {
  const url = process.env.YULA_REPORT_DATABASE_URL;
  if (!url) throw new RangeError("YULA_REPORT_DATABASE_URL is missing");
  // The connection rules of the site (TLS, schema, one connection), for this process only and with this login only.
  process.env.YULA_INTAKE_DATABASE_URL = url;
  delete process.env.YULA_MAIL_DATABASE_URL;
  delete process.env.YULA_PURGE_DATABASE_URL;

  const now = new Date();
  const lines = await readVisits(getPool("intake"), now);
  console.log(`Read ${now.toISOString()} · days in Istanbul, the last one is still running`);
  console.log("A visit is one browser tab that did something from the list below on one day. Who only opened the product list, contact, consulting or links start page is in no line.");
  console.log("A day that is missing or small can be a quiet one, one with the count switched off, or one with a failure.");
  if (lines.length === 0) console.log("no visit stored");
  for (const { day, event, product, visits, messages } of lines) {
    const what = event ? `  ${event}${product ? ` · ${product}` : ""}` : "any event";
    console.log(`${day}  ${what.padEnd(46)}${String(visits).padStart(7)} visits${String(messages).padStart(7)} messages`);
  }
}

main()
  .catch((error) => {
    const state = sqlState(error);
    console.error("no report:", errorName(error), state ?? "no-code", state === "42501" ? "this login may not read the whole table" : "");
    process.exitCode = 1;
  })
  .finally(() => resetPool("intake"));
