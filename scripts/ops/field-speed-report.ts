/**
 * YL-103: the speed real visitors get, 75th percentile per device kind with the sample size (docs/operations/field-speed.md).
 *   pnpm exec tsx scripts/ops/field-speed-report.ts [--page <kind>]
 * Needs YULA_COUNT_DATABASE_URL (the read-only count role: it can read this report and the purge counts, no table) and
 * YULA_DATABASE_SCHEMA. Reads only. Prints no address and no error text.
 */
import { parseArgs } from "node:util";
import { Client } from "pg";
import { FIELD_PAGES, type FieldPage } from "../../src/lib/field-speed";
import { errorName, sqlState } from "../../src/server/error-report";
import { formatLine, readFieldSpeed } from "../../src/server/field-speed";

async function main() {
  const { values } = parseArgs({ options: { page: { type: "string", default: "all" } } });
  if (!([...FIELD_PAGES, "all"] as string[]).includes(values.page)) throw new RangeError("unknown page kind");
  const connectionString = process.env.YULA_COUNT_DATABASE_URL;
  const schema = process.env.YULA_DATABASE_SCHEMA;
  if (!connectionString || !schema || !/^[a-z_][a-z0-9_]{0,62}$/.test(schema)) throw new TypeError("address or schema missing");
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(new URL(connectionString).hostname);
  const client = new Client({ connectionString, connectionTimeoutMillis: 10_000, options: `-c search_path=${schema}`, ssl: local ? undefined : { rejectUnauthorized: true } });
  client.on("error", () => {}); // a lost connection fails the query below, which is reported there
  try {
    await client.connect();
    const lines = await readFieldSpeed(client, values.page as FieldPage | "all");
    console.log(`Last four full weeks and the running one · page: ${values.page}`);
    for (const line of lines) console.log(formatLine(line));
  } finally {
    await client.end().catch(() => {});
  }
}

main().catch((error) => {
  console.error("no report:", errorName(error), sqlState(error) ?? "no-code", `(page kinds: all, ${FIELD_PAGES.join(", ")})`);
  process.exitCode = 1;
});
