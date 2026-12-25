/**
 * YL-079, YL-052g: visits per day in Istanbul, event and product (docs/operations/visit-count.md). Reads only.
 *   pnpm exec tsx scripts/ops/visit-report.ts
 * Needs YULA_COUNT_DATABASE_URL (the read-only count login: it may call visit_totals() of migration 0024 and read four views, no
 * table) and YULA_DATABASE_SCHEMA. Prints no address, no session value and no error text.
 */
import { Client } from "pg";
import type { VisitLine } from "../../src/server/attribution";
import { errorName, sqlState } from "../../src/server/error-report";

const HINTS: Record<string, string> = {
  "42501": "this login may not ask for the totals, or the database would show only a part of the rows",
  "25000": "the day changed in Istanbul while it was counting, start it again",
  "42883": "migration 0024 is missing, or the schema name is wrong",
  "42P01": "migration 0027 is missing, so nobody knows whether a day was full",
};

async function main() {
  const connectionString = process.env.YULA_COUNT_DATABASE_URL;
  const schema = process.env.YULA_DATABASE_SCHEMA;
  if (!connectionString || !schema || !/^[a-z_][a-z0-9_]{0,62}$/.test(schema)) throw new TypeError("address or schema missing");
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(new URL(connectionString).hostname);
  const client = new Client({ connectionString, connectionTimeoutMillis: 10_000, options: `-c search_path=${schema}`, ssl: local ? undefined : { rejectUnauthorized: true } });
  client.on("error", () => {}); // a lost connection fails the query below, which is reported there
  try {
    await client.connect();
    const { rows: lines } = await client.query<VisitLine>(
      `SELECT day::text, event, product, visits::int, messages::int FROM visit_totals(30)
        ORDER BY visit_totals.day, event IS NOT NULL, event, product NULLS FIRST`,
    );
    // Asked after the totals: a day that became full in between is then called full, never the other way round.
    const { rows: days } = await client.query<{ day: string; full_from: string }>("SELECT day::text, full_from FROM visit_full_days");
    const full = new Map(days.map((one) => [one.day, one.full_from]));
    console.log(`Read ${new Date().toISOString()} · days in Istanbul, the last one is still running`);
    console.log("A visit is one browser tab that did something from the list below on one day. Who only opened the product list, contact, consulting or links start page is in no line.");
    console.log("A day that is missing or small can be a quiet one, one with the count switched off, or one with a failure.");
    console.log("A visit turned away because too many came at the same moment is in no line and is not shown here.");
    if (lines.length === 0) console.log("no visit stored");
    if (full.size > 0) console.log("On a full day nothing was counted after the minute shown: its numbers end there and are no total of the day.");
    for (const { day, event, product, visits, messages } of lines) {
      const until = full.get(day);
      if (until && !event) {
        console.log(`${day}  full from ${until}, no total`);
        continue;
      }
      const what = event ? `  ${event}${product ? ` · ${product}` : ""}` : "any event";
      console.log(`${day}  ${what.padEnd(46)}${String(visits).padStart(7)} visits${String(messages).padStart(7)} messages${until ? ` until ${until}` : ""}`);
    }
  } finally {
    await client.end().catch(() => {});
  }
}

main().catch((error) => {
  const state = sqlState(error);
  console.error("no report:", errorName(error), state ?? "no-code", (state && HINTS[state]) ?? "");
  process.exitCode = 1;
});
