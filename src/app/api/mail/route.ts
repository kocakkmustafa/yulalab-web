import { NextResponse } from "next/server";
import { getPool, isDatabaseConfigured } from "@/server/db";
import { withDatabase } from "@/server/database-scope";
import { authorisedForMail } from "@/server/cron-auth";
import { drainWithLease, mailTransport } from "@/server/mail";
import { errorName, reportError } from "@/server/error-report";
import { staffNotice } from "@/server/staff-notice";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Drains `event_outbox`.
 *
 * The counterpart to /api/purge, and written for the same failure: a queue
 * that nothing consumes is indistinguishable from one that works, right up
 * until somebody asks why no receipt arrived. `createLead()` has been
 * writing outbox rows since it shipped; until this route existed, nothing
 * read them.
 *
 * Returns the counts rather than logging them. `skipped` and `blocked` are
 * the ones worth watching: a run reporting skipped > 0 forever means the
 * mail credentials were never configured, and a queue quietly filling up
 * looks identical to a healthy one from the outside.
 *
 * `delivered` counts mails the provider ACCEPTED. With Google and Amazon there is no later
 * report: a mail that comes back lands in the mailbox (docs/operations/mail-google.md, mail-ses.md).
 */
export const GET = withDatabase(async (request: Request): Promise<Response> => {
  if (!authorisedForMail(request)) {
    return NextResponse.json({ drained: null, reason: "unauthorized" }, { status: 401 });
  }
  if (!isDatabaseConfigured("mail")) {
    return NextResponse.json({ drained: null, reason: "storage_unavailable" }, { status: 503 });
  }

  try {
    const result = await drainWithLease(await getPool("mail"), mailTransport());
    if (
      result.aborted || result.uncertain > 0 || result.failed > 0 ||
      result.blocked > 0 || result.skipped > 0 || (result.dead ?? 0) > 0 || (result.held ?? 0) > 0 ||
      result.quotaStuck || result.staffNoticeOverdue || staffNotice().state === "refused"
    ) {
      /* A non-zero `dead` count means rows exhausted every retry: people who
         will never receive a receipt, and nothing will ever try again. That
         is the precise failure this feature exists to avoid, so it is worth
         a status a monitor notices, not a line in a 200 body.

         It stays red until those rows purge, up to thirty days. Accepted
         deliberately: reaching it takes five failed attempts (which can
         include an uncertain network outcome). The remedy is to reconcile
         those outcomes, not to infer five definite provider refusals.
         `held` (a send with an unknown outcome) waits for the same person.
         `retrying` (a verification mail that is sent again by itself, YL-061c3)
         does not: it is part of `remaining`, and turns into `held` if it fails.
         `quotaWaiting` is not a fault either; `quotaStuck` (two days without room in the quota) is.
         A staff notice that is switched on without a valid recipient, or waits longer than a day, is one too (YL-063). */
      // 503 so a monitor sees it, WITH the counts that did happen. The
      // sibling purge route makes the same argument: a job that half-worked
      // must not report success — and must not report zero either, which is
      // what discarding the counts on the way out would do.
      return NextResponse.json(result, { status: 503 });
    }
    // A bounded, successful batch may leave more work. This is not proof
    // that the whole queue was delivered: the scheduler must inspect the
    // counts/age and drain often enough before intake can be activated.
    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    // Name only: a driver error can quote the row it was working on, and
    // that row points at a person.
    console.error("outbox drain failed", errorName(error));
    reportError(error, "/api/mail");
    return NextResponse.json({ drained: null, reason: "drain_failed" }, { status: 503 });
  }
});
