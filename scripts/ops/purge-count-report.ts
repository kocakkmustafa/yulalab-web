/**
 * YL-074: how many stored rows are past their period, how old the oldest is and how the ages spread (docs/operations/purge-count.md).
 *   pnpm exec tsx scripts/ops/purge-count-report.ts
 * Needs YULA_COUNT_DATABASE_URL (the read-only count role: numbers from views, no table) and YULA_DATABASE_SCHEMA.
 * Deletes nothing. Prints no row, no address and no error text. Run it on an own machine: the numbers are not for a public log.
 *
 * Three different answers per table: a number (0 is a number), "not readable" and "missing". With one of the last two no number is
 * shown at all, because the counts lean on each other, and the script ends with an error.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { Client } from "pg";
import { errorName, sqlState } from "../../src/server/error-report";

const STEPS = [
  ["today", "today"], ["days_1_6", "1-6 d"], ["days_7_29", "7-29 d"], ["days_30_89", "30-89 d"], ["days_90_364", "90-364 d"], ["days_365_up", "365+ d"],
] as const;
type Line = { target: string; affected: string | null; oldest_days: number | null; without_date: string } & Record<(typeof STEPS)[number][0], string>;
/** Closed, not deleted: the link of an unconfirmed request ends, the request itself stays until its own date. */
const ONLY_CLOSED = "data_requests_expired";

const print = (cells: string[]) => console.log(cells.map((cell, i) => (i === 0 ? cell.padEnd(24) : cell.padStart(10))).join(""));

async function report(client: Client): Promise<boolean> {
  // One moment for both answers, and a second lock beside the missing rights.
  await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
  const visibility = readFileSync(path.resolve(import.meta.dirname, "../../db/operations/read-count-visibility.sql"), "utf8");
  const tables = (await client.query<{ table_name: string; state: string }>(visibility)).rows;
  if (tables.length === 0 || tables.some((table) => table.state !== "readable")) {
    for (const { table_name, state } of tables) print([table_name, state === "readable" ? "not counted" : state.toUpperCase()]);
    console.log("NO RESULT: a table cannot be read or is missing. This is not a zero.");
    return false;
  }
  const { rows } = await client.query<Line & { at: Date }>("SELECT now() AS at, * FROM purge_due_ages ORDER BY target");
  const wrong = rows.filter((row) => row.affected === null || STEPS.reduce((sum, [step]) => sum + Number(row[step]), 0) !== Number(row.affected));
  if (rows.length === 0 || wrong.length > 0) {
    console.log(`NO RESULT: the steps and the total do not agree (${wrong.map((row) => row.target).join(", ") || "no line"}). This is not a zero.`);
    return false;
  }
  console.log(`Counted ${rows[0].at.toISOString()}. Nothing was deleted. "oldest" and the steps: whole days (UTC) since the period ended.`);
  print(["", "due", "oldest", ...STEPS.map(([, head]) => head), "no date"]);
  for (const row of rows) {
    print([row.target, row.affected ?? "", row.oldest_days === null ? "-" : `${row.oldest_days} d`, ...STEPS.map(([step]) => row[step]), row.without_date]);
  }
  const deleted = rows.filter((row) => row.target !== ONLY_CLOSED).reduce((sum, row) => sum + Number(row.affected), 0);
  console.log(`A deletion now would take ${deleted} rows${deleted === 0 ? ". ZERO: every table was read." : ", and what belongs to them (consents of a message, mails of a request)."}`);
  console.log(`"${ONLY_CLOSED}" are not deleted: only their old confirmation link is closed.`);
  return true;
}

async function main() {
  const connectionString = process.env.YULA_COUNT_DATABASE_URL;
  const schema = process.env.YULA_DATABASE_SCHEMA;
  if (!connectionString || !schema || !/^[a-z_][a-z0-9_]{0,62}$/.test(schema)) throw new TypeError("address or schema missing");
  const address = new URL(connectionString);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(address.hostname);
  // What the address says about encryption wins over the option below: only the values that keep the check of the server.
  if (address.searchParams.has("host")) throw new RangeError("the address names a second server");
  const weaker = ["ssl", "uselibpqcompat"].some((name) => address.searchParams.has(name))
    || address.searchParams.getAll("sslmode").some((mode) => !["require", "verify-ca", "verify-full"].includes(mode));
  if (!local && weaker) throw new RangeError("the address turns the check of the server off");
  const client = new Client({ connectionString, connectionTimeoutMillis: 10_000, options: `-c search_path=${schema}`, ssl: local ? undefined : { rejectUnauthorized: true } });
  client.on("error", () => {}); // a lost connection fails the query, which is reported below
  try {
    await client.connect();
    if (!(await report(client))) process.exitCode = 1;
  } finally {
    await client.end().catch(() => {});
  }
}

main().catch((error) => {
  console.error("NO RESULT, this is not a zero:", errorName(error), sqlState(error) ?? "no-code");
  process.exitCode = 1;
});
