import type { Pool } from "pg";
import { withDatabase } from "@/server/database-scope";
import { getPool, validateDatabaseRoleConfiguration } from "@/server/db";
import { sqlState } from "@/server/error-report";
import { inPlace, NoPlaceError } from "@/server/places";

/**
 * YL-092: the only way to the database for a counted visit or a speed value. Both come without a proof of work, so they have a
 * login of their own with few connections (role `tally`, migration 0027). There is no way back to the login of the forms.
 */

/** Then the event is not counted, and the answer says so. The visitor never waits for it. */
const COUNT_WAIT_MS = 1_000;
/** How long this server leaves the database alone after it could not connect: also a refused one costs it something. */
const PAUSE_MS = 2_000;
let pausedUntil = 0;
let said = "";

/** Null, or why nothing can be counted: the fixed word of the configuration check. Written into the log once per server and reason. */
export function countingClosed(): string | null {
  const configuration = validateDatabaseRoleConfiguration("tally");
  if (configuration.ready) return null;
  const { reason } = configuration;
  if (said !== reason) console.error("counting is closed, the login for it is not usable:", reason);
  said = reason;
  return "no_counting_login";
}

function notPaused(): void {
  if (Date.now() < pausedUntil) throw new NoPlaceError();
}

/** The driver or Node says that the connection did not come, was closed or gave no answer in time. */
function nobodyAnswered(error: unknown): boolean {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
  return (typeof code === "string" && /^E[A-Z]+$/.test(code)) || (typeof message === "string" && /timeout|timed out|connection|refused/i.test(message));
}

/** Runs `work` with the login of the counts, a few at a time. NoPlaceError: every place or connection is taken. */
export async function count<T>(work: (pool: Pool) => Promise<T>): Promise<T> {
  notPaused();
  try {
    return await inPlace("counts", COUNT_WAIT_MS, withDatabase(async () => {
      notPaused();
      return work(await getPool("tally"));
    }));
  } catch (error) {
    if (error instanceof NoPlaceError) throw error;
    const state = sqlState(error);
    // 53300: the login, or the whole database, has no connection left. 28, 08, 57P: not let in, cut off, shutting down.
    // Other servers count too; this one steps back, so that it does not knock with every visit.
    if (nobodyAnswered(error) || /^(53300|28|08|57P)/.test(state ?? "")) pausedUntil = Date.now() + PAUSE_MS;
    if (state === "53300") throw new NoPlaceError();
    throw error;
  }
}

/** Test-only. */
export function resetTally(): void {
  pausedUntil = 0;
  said = "";
}
