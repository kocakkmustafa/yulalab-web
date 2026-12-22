#!/usr/bin/env node
/**
 * YL-052a: the two things about a new, empty database that follow from the repository and are never written by hand twice.
 *
 *   node scripts/db/empty-target.mjs expected   prints the expected rights as one line of JSON. db/operations/read-effective-rights.sql
 *                                               calls it: tests/helpers/db-role-matrix.ts (tables, columns, functions) and
 *                                               db/operations/expected-definitions.json (row rules, triggers,
 *                                               function bodies, what the views read).
 *   node scripts/db/empty-target.mjs write      writes db/operations/apply-empty-target.sql from db/operations/migration-order.json.
 *
 * AFTER A NEW MIGRATION: `write`, then `pnpm exec vitest run tests/db-effective-rights.test.ts -u` (it applies all migrations and refreshes the
 * definitions and the state lines), and READ the diff of the two refreshed files: a row rule that became wider shows there and
 * nowhere else. Rights are not refreshed: db-role-matrix.ts is decided by hand. Reads files only; opens no connection.
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = path.resolve(import.meta.dirname, "../..");
const read = (file) => readFileSync(path.join(ROOT, file), "utf8");
const APPLY = "db/operations/apply-empty-target.sql";
const FIRST = "-- >>> migrations (scripts/db/empty-target.mjs write)\n";
const LAST = "-- <<< migrations\n";

async function expected() {
  const { RELATIONS, FUNCTIONS } = await import(pathToFileURL(path.join(ROOT, "tests/helpers/db-role-matrix.ts")).href);
  return JSON.stringify({ relations: RELATIONS, functions: FUNCTIONS, definitions: JSON.parse(read("db/operations/expected-definitions.json")) });
}

/** One migration: in its own transaction (its own BEGIN, or one written here), its output hidden, then the state line. */
function step(file) {
  let sql = `\\ir ../migrations/${file}\n`;
  if (file === "0004_access_boundary.sql") {
    sql += `-- The row read-live-state.sql looks for. It says which way was taken; the rollback for 0001-0004 refuses it.
INSERT INTO yulalab_migration_ledger (migration_id, prestate)
VALUES ('0001-0004-access-boundary-v2', '{"route": "apply-empty-target", "migration_level": 0, "schema_acl": "not captured"}');
`;
  }
  if (!/^BEGIN;/m.test(read(`db/migrations/${file}`))) sql = `BEGIN;\n${sql}COMMIT;\n`;
  return `\\o /dev/null\n${sql}\\o\n\\set step ${file.slice(0, -4)}\n\\ir empty-target-state.sql\n`;
}

const command = process.argv[2];
if (command === "expected") {
  console.log(await expected());
} else if (command === "write") {
  const text = read(APPLY);
  const [from, to] = [text.indexOf(FIRST), text.indexOf(LAST)];
  if (from < 0 || to < from) throw new Error(`${APPLY}: the two marker lines are missing`);
  const files = JSON.parse(read("db/operations/migration-order.json")).order.map((entry) => entry.file);
  writeFileSync(path.join(ROOT, APPLY), text.slice(0, from + FIRST.length) + files.map(step).join("\n") + text.slice(to));
} else {
  console.error("usage: node scripts/db/empty-target.mjs expected|write");
  process.exitCode = 3;
}
