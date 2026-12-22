import type { PoolClient } from "pg";
import type { Locale } from "@/i18n/locales";

/**
 * The page language to store with a NEW record, or undefined for "leave the
 * column out of the statement" (YL-065 b): the caller did not say it, or the
 * database has no migration 0019 yet. A form never fails because the column is missing.
 * Runs in the caller's transaction, just before its INSERT.
 */
export async function storableDisplayLocale(
  db: Pick<PoolClient, "query">,
  table: "leads" | "data_requests",
  displayLocale: Locale | undefined,
): Promise<Locale | undefined> {
  if (displayLocale === undefined) return undefined;
  const { rows } = await db.query<{ present: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM pg_attribute
        WHERE attrelid = to_regclass($1) AND attname = 'display_locale' AND NOT attisdropped
     ) AS present`,
    [table],
  );
  if (rows[0]?.present) return displayLocale;
  // Fixed text only: no language, no record id.
  console.warn(JSON.stringify({
    event: "display_locale_not_stored", table: table === "leads" ? "leads" : "data_requests", hint: "migration 0019 not applied",
  }));
  return undefined;
}
