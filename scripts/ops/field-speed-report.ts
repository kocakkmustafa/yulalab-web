/**
 * YL-103: 75th percentile per device kind, always with the sample size (docs/operations/field-speed.md). Reads only.
 *   pnpm exec tsx scripts/ops/field-speed-report.ts [--page <kind>] [--release <40-hex>]
 * Needs YULA_INTAKE_DATABASE_URL and YULA_DATABASE_SCHEMA like the site. Prints no address and no error text.
 */
import { parseArgs } from "node:util";
import { FIELD_PAGES } from "../../src/lib/field-speed";
import { getPool, resetPool } from "../../src/server/db";
import { errorName, sqlState } from "../../src/server/error-report";
import { formatLine, readFieldSpeed } from "../../src/server/field-speed";

async function main() {
  const { values } = parseArgs({ options: { page: { type: "string" }, release: { type: "string" } } });
  if (values.page && !(FIELD_PAGES as string[]).includes(values.page)) throw new RangeError("unknown page kind");
  const lines = await readFieldSpeed(getPool("intake"), values);
  console.log(`Last four weeks and the running one · page: ${values.page ?? "all"} · version: ${values.release ?? "all"}`);
  for (const line of lines) console.log(formatLine(line));
}

main()
  .catch((error) => {
    console.error("no report:", errorName(error), sqlState(error) ?? "no-code", `(page kinds: ${FIELD_PAGES.join(", ")})`);
    process.exitCode = 1;
  })
  .finally(() => resetPool("intake"));
