import { NextResponse } from "next/server";
import { getPool, isDatabaseConfigured } from "@/server/db";
import { withDatabase } from "@/server/database-scope";
import { purgeExpiredAttributions } from "@/server/attribution";
import { purgeExpiredLeads, purgeExpiredOutbox } from "@/server/leads";
import { purgeDataRequestResidue } from "@/server/data-requests";
import { purgeFieldSpeed } from "@/server/field-speed";
import { purgeMailCounts } from "@/server/mail-count";
import { purgeRequestProofs } from "@/server/request-proof";
import { purgeRequestGate, type GatePurgeResult } from "@/server/purge-request-gate";
import { authorisedByCronSecret } from "@/server/cron-auth";
import { purgeEnabled } from "@/server/purge-switch";
import { errorName, reportError, sqlState } from "@/server/error-report";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Deletes attribution rows past their 30-day retention.
 *
 * This route exists because the retention promise was, for one review
 * cycle, a lie: `purgeExpiredAttributions()` was written, indexed and
 * covered by a passing test — and called from nowhere in production. The
 * public privacy page stated "raw records are deleted after 30 days" in the
 * unconditional present tense while nothing deleted anything. A green test
 * for a job that never runs is the most convincing kind of nothing.
 *
 * Run by the timer Worker `workers/purge` (daily, 01:00 UTC = 04:00
 * Europe/Istanbul), which calls this handler in its own process with a bearer
 * secret made for that one run. That schedule is what makes the "raw records are
 * deleted after 30 days" sentence on /privacy true; `tests/purge-route.test.ts`
 * asserts the schedule exists and is daily, because the failure this route
 * was written for was a purge function nothing called.
 *
 * Without the secret set the route
 * refuses rather than running unauthenticated — a public endpoint that
 * deletes rows is not something to leave open, even when the deletion is
 * one we want.
 */
export const GET = withDatabase(async (request: Request): Promise<Response> => {
  // One answer for "no secret configured" and "wrong secret", so an
  // anonymous caller cannot learn which it is.
  if (!authorisedByCronSecret(request)) {
    return NextResponse.json({ purged: null, reason: "unauthorized" }, { status: 401 });
  }
  // WEB-162: off by default and independent of every secret. Checked after
  // the auth gate (an unauthorised caller learns nothing about the switch)
  // and before any storage check or pool, so a disabled purge opens no
  // database connection and deletes no row.
  if (!purgeEnabled()) {
    return NextResponse.json({ purged: null, reason: "purge_disabled" }, { status: 503 });
  }
  if (!isDatabaseConfigured("purge")) {
    return NextResponse.json({ purged: null, reason: "storage_unavailable" }, { status: 503 });
  }

  try {
    // Returned rather than logged-and-forgotten: a purge that silently does
    // nothing looks exactly like one that works.
    // Both retentions run here. purgeExpiredLeads shipped with NO caller —
    // the exact defect this route was created to atone for, one file away,
    // while its own docstring said the count existed "so a scheduled run can
    // be observed rather than assumed". There was no scheduled run.
    //
    // Independently, because chaining them created a new coupling: if 0002
    // has not been applied to a database, a missing `leads` table would take
    // the ATTRIBUTION purge down with it — and that one enforces a retention
    // promise already published on /privacy. Each runs; a failure in one is
    // reported loudly rather than silently swallowed, and never cancels the
    // other.
    const now = new Date();
    const pool = await getPool("purge");
    const failures: string[] = [];

    let purged: number | null = null;
    try {
      purged = await purgeExpiredAttributions(pool, now);
    } catch (error) {
      failures.push("attributions");
      console.error("attribution purge failed", errorName(error));
      reportError(error, "/api/purge");
    }

    let purgedLeads: number | null = null;
    try {
      purgedLeads = await purgeExpiredLeads(pool, now);
    } catch (error) {
      failures.push("leads");
      console.error("lead purge failed", errorName(error));
      reportError(error, "/api/purge");
    }

    let expiredVerifications: number | null = null;
    let purgedDataRequests: number | null = null;
    try {
      const residue = await purgeDataRequestResidue(pool, now);
      expiredVerifications = residue.expired;
      purgedDataRequests = residue.deleted;
    } catch (error) {
      failures.push("verifications");
      console.error("verification residue purge failed", errorName(error));
      reportError(error, "/api/purge");
    }

    let purgedOutbox: number | null = null;
    try {
      purgedOutbox = await purgeExpiredOutbox(pool, now);
    } catch (error) {
      failures.push("outbox");
      console.error("outbox purge failed", errorName(error));
      reportError(error, "/api/purge");
    }

    // Ended request counts, spent proofs and day salts (YL-061f). The scheduler keeps no answer, so the four numbers
    // are also written to the log, on every run: they are the proof that it ran.
    let gate: GatePurgeResult | null = null;
    try {
      gate = await purgeRequestGate(pool, now);
      console.log("request gate purge:", JSON.stringify({ deleted: gate.deleted, salts: gate.salts, overdue: gate.overdue, remaining: gate.remaining }));
      if (gate.overdue > 0) console.error("request gate purge: rows an earlier run should have deleted:", gate.overdue);
    } catch (error) {
      failures.push("gate");
      console.error("request gate purge failed", errorName(error));
      reportError(error, "/api/purge");
    }

    // The hourly mail counts (YL-062): numbers only, kept 62 days. Null: the table does not exist.
    let mailCounts: number | null = null;
    try {
      mailCounts = await purgeMailCounts(pool, now);
    } catch (error) {
      failures.push("mail-counts");
      console.error("mail count purge failed", errorName(error));
      reportError(error, "/api/purge");
    }

    // The weekly speed counts (YL-103): numbers only, kept 13 weeks. Null: the table does not exist.
    let speedCounts: number | null = null;
    try {
      speedCounts = await purgeFieldSpeed(pool, now);
    } catch (error) {
      failures.push("speed-counts");
      console.error("speed count purge failed", errorName(error));
      reportError(error, "/api/purge");
    }

    // What stays of a handled data request (YL-063): number, day, result, kept 3 years. Null: the table does not exist.
    let requestProofs: number | null = null;
    try {
      requestProofs = await purgeRequestProofs(pool, now);
    } catch (error) {
      failures.push("request-proofs");
      console.error("request proof purge failed", errorName(error));
      reportError(error, "/api/purge");
    }

    if (failures.length > 0) {
      // 503 so a monitor sees it, with the counts that DID run — a retention
      // job that half-worked must not report success.
      return NextResponse.json({ purged, purgedLeads, purgedOutbox, expiredVerifications, purgedDataRequests, gate, mailCounts, speedCounts, requestProofs, failed: failures }, { status: 503 });
    }
    return NextResponse.json({ purged, purgedLeads, purgedOutbox, expiredVerifications, purgedDataRequests, gate, mailCounts, speedCounts, requestProofs }, { status: 200 });
  } catch (error) {
    // Class and SQLSTATE only (WEB-119): `error.message` from the driver can
    // carry connection details or row values, and this log is the only place
    // the failure is recorded. The sibling steps above already log `name` only.
    console.error(
      "purge failed",
      errorName(error),
      sqlState(error) ?? "no-code",
    );
    reportError(error, "/api/purge");
    return NextResponse.json({ purged: null, reason: "purge_failed" }, { status: 503 });
  }
});
