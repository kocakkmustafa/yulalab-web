import { NextResponse } from "next/server";
import { getPool, isDatabaseConfigured } from "@/server/db";
import { withDatabase } from "@/server/database-scope";
import { errorName, reportError } from "@/server/error-report";
import { BOUNDED_READ_STATUS, readBounded } from "@/server/http";
import { settleMailEvents } from "@/server/mail";
import { mailEventsProof, mailEventsSigned, readMailEvents } from "@/server/mail-sendgrid-events";
import { staffNotice } from "@/server/staff-notice";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The provider sends events in bundles below this size. */
const MAX_BODY_BYTES = 1_000_000;

/**
 * The mail provider's signed word about what happened to an accepted mail (YL-063, docs/operations/staff-notice.md).
 * Closed unless the staff notice is switched on with the provider's public key. The body names addresses of the whole
 * account: nothing of it is logged, stored or answered. A failure is 503, and the provider sends the bundle again.
 */
export const POST = withDatabase(async (request: Request): Promise<Response> => {
  const notice = staffNotice();
  if (notice.state !== "ready" || !notice.eventsKey || !isDatabaseConfigured("mail")) {
    return NextResponse.json({ error: "not_configured" }, { status: 503 });
  }
  const proof = mailEventsProof(request.headers);
  if (!proof) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const read = await readBounded(request, MAX_BODY_BYTES);
  if (!read.ok) return NextResponse.json({ error: read.reason }, { status: BOUNDED_READ_STATUS[read.reason] });
  if (!mailEventsSigned(notice.eventsKey, proof, read.text, new Date())) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const events = readMailEvents(read.text);
  if (!events) return NextResponse.json({ error: "malformed_json" }, { status: 400 });
  if (!events.length) return NextResponse.json({ delivered: 0, refused: 0 });
  try {
    const settled = await settleMailEvents(await getPool("mail"), events);
    if (settled.refused) {
      console.error("a note about a verified data request was accepted by the mail provider but not delivered: operator needed");
    }
    return NextResponse.json(settled);
  } catch (error) {
    console.error("mail events could not be recorded", errorName(error));
    reportError(error, "/api/mail/events");
    return NextResponse.json({ error: "temporarily_unavailable" }, { status: 503 });
  }
});
