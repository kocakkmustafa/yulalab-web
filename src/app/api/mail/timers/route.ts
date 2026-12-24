import { NextResponse } from "next/server";
import { authorisedForMail } from "@/server/cron-auth";
import { getPool, isDatabaseConfigured } from "@/server/db";
import { withDatabase } from "@/server/database-scope";
import { errorName, reportError, sqlState } from "@/server/error-report";
import { BOUNDED_READ_STATUS, readBounded } from "@/server/http";
import { parseTimerAnswers, recordTimerAnswers } from "@/server/timer-watch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The longest valid message is below 200 bytes. */
const MAX_BODY_BYTES = 512;
const NO_STORE = { "Cache-Control": "no-store" };

const answer = (body: Record<string, unknown>, status: number) => NextResponse.json(body, { status, headers: NO_STORE });

/**
 * YL-030, YL-055: once a day the mail timer Worker says when GitHub last started our watchers by itself
 * (docs/operations/job-alarms.md). Same secret as the mail run: whoever has it can at most make us mail ourselves, once
 * a day for each timer, in our own words around a time of their choice.
 *
 * 401 wrong secret · 400/408/413 not exactly the agreed message · 503 no storage · 200 one fixed word for each timer
 */
export const POST = withDatabase(async (request: Request): Promise<Response> => {
  if (!authorisedForMail(request)) return answer({ error: "unauthorized" }, 401);
  const read = await readBounded(request, MAX_BODY_BYTES);
  if (!read.ok) return answer({ error: read.reason }, BOUNDED_READ_STATUS[read.reason]);
  let json: unknown;
  try {
    json = JSON.parse(read.text);
  } catch {
    return answer({ error: "invalid" }, 400);
  }
  const answers = parseTimerAnswers(json);
  if (!answers) return answer({ error: "invalid" }, 400);

  if (!isDatabaseConfigured("intake")) return answer({ error: "storage_unavailable" }, 503);
  try {
    return answer(await recordTimerAnswers(await getPool("intake"), answers, new Date()), 200);
  } catch (error) {
    console.error("timer answers could not be recorded", errorName(error), sqlState(error) ?? "no-code");
    reportError(error, "/api/mail/timers");
    return answer({ error: "storage_unavailable" }, 503);
  }
});

export async function GET(): Promise<Response> {
  return answer({ error: "method_not_allowed" }, 405);
}
