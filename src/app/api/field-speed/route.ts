import { NextResponse } from "next/server";
import { fieldSpeedEnabled } from "@/lib/field-speed";
import { requestAllows } from "@/lib/measurement-choice";
import { getPool, isDatabaseConfigured } from "@/server/db";
import { withDatabase } from "@/server/database-scope";
import { inPlace, NoPlaceError } from "@/server/places";
import { errorName, reportError, sqlState } from "@/server/error-report";
import { parseFieldSpeed, recordFieldSpeed } from "@/server/field-speed";
import { BOUNDED_READ_STATUS, readBounded } from "@/server/http";
import { buildSha } from "@/server/platform";
import { allowRequest, clientIp, ipCounterSubject } from "@/server/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The longest valid message is below 200 bytes. */
const MAX_BODY_BYTES = 512;
/** Then the value is not counted, and the answer says so. The visitor never waits for it. */
const COUNT_WAIT_MS = 1_000;
const NO_STORE = { "Cache-Control": "no-store" };

const refuse = (reason: string, status: number) =>
  NextResponse.json({ stored: false, reason }, { status, headers: NO_STORE });

/**
 * YL-103: takes one anonymous speed message (docs/operations/field-speed.md). Not /api/events: that contract demands
 * a session value and a page address, and this one must have neither.
 *
 * 404 switch off · 403 not sent by a page of this site · 204 no yes from the visitor, or the browser asks not to be tracked: nothing read or kept
 * 429 too many · 400/408/413 not exactly the agreed message · 503 no storage (also: table not there yet) · 202 taken (one drawn value is counted)
 */
export const POST = withDatabase(async (request: Request): Promise<Response> => {
  if (!fieldSpeedEnabled()) return refuse("off", 404);
  // Every browser that can measure sends this header. A script can forge it: a filter, not an authentication.
  if (request.headers.get("sec-fetch-site") !== "same-origin") return refuse("origin", 403);
  if (!requestAllows(request.headers, "speed")) {
    return new Response(null, { status: 204, headers: NO_STORE });
  }

  // The caller's address is used here only, in memory and unreadable (rate-limit.ts), and is never written.
  const ip = clientIp(request.headers);
  if (!allowRequest(`speed:${ip ? ipCounterSubject(ip) : "unknown"}`)) return refuse("rate_limited", 429);

  const read = await readBounded(request, MAX_BODY_BYTES);
  if (!read.ok) return refuse(read.reason, BOUNDED_READ_STATUS[read.reason]);
  let json: unknown;
  try {
    json = JSON.parse(read.text);
  } catch {
    return refuse("invalid", 400);
  }
  const speed = parseFieldSpeed(json, buildSha());
  if (!speed) return refuse("invalid", 400);

  if (!isDatabaseConfigured("intake")) return refuse("storage_unavailable", 503);
  try {
    // YL-092: a few at a time, so that counting never takes the connections of a form.
    await inPlace("counts", COUNT_WAIT_MS, withDatabase(async () => recordFieldSpeed(await getPool("intake"), speed)));
  } catch (error) {
    // Every place taken: not a fault, so no line and no report.
    if (error instanceof NoPlaceError) return refuse("storage_unavailable", 503);
    console.error("field speed write failed", errorName(error), sqlState(error) ?? "no-code");
    reportError(error, "/api/field-speed");
    return refuse("storage_unavailable", 503);
  }
  return NextResponse.json({ accepted: true }, { status: 202, headers: NO_STORE });
});

export async function GET(): Promise<Response> {
  return NextResponse.json({ error: "method_not_allowed" }, { status: 405 });
}
