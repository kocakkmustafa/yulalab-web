import { NextResponse } from "next/server";
import { getPool, isDatabaseConfigured } from "@/server/db";
import { withDatabase } from "@/server/database-scope";
import { allowRequest, clientIp, ipCounterSubject } from "@/server/rate-limit";
import { BOUNDED_READ_STATUS, readBounded } from "@/server/http";
import { completeDataRequest, DataRequestUnauthorizedError, isDataRequestProduct } from "@/server/data-requests";
import { errorName, reportError } from "@/server/error-report";
import { closeWithResult, isRequestResult } from "@/server/request-proof";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * WEB-206: the staff path of the data-request life cycle, the one caller of completeDataRequest.
 *
 * POST { requestId, assignedTo, product, result? } with `Authorization: Bearer <DATA_REQUEST_COMPLETION_SECRET>`. Staff
 * only: the secret is compared in constant time inside completeDataRequest, and an unset, wrong or expired
 * (DATA_REQUEST_COMPLETION_EXPIRES_AT) secret gets the same 401, so a deployment without the variables completes
 * nothing. `product` is required, null for a request that names none: a record of another product is not closed
 * (`completed: false`, as for an unknown or already closed one). It writes completed_at and the internal owner id of
 * a VERIFIED request, which is what lets the purge delete it before the retention ceiling. `result` is one word of
 * REQUEST_RESULTS and stays for three years as the proof (request-proof.ts); left out, the proof says "not_stated" and that
 * cannot be changed later. With it the answer also says whether the proof was kept (`proof`). The credential is
 * never read from the body or the query string, and no body or log line carries an address or the secret.
 */
const MAX_BODY_BYTES = 512;
const ALLOWED_FIELDS = new Set(["requestId", "assignedTo", "product", "result"]);

function bearer(request: Request): string {
  const header = request.headers.get("authorization") ?? "";
  return header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
}

export const POST = withDatabase(async (request: Request): Promise<Response> => {
  const read = await readBounded(request, MAX_BODY_BYTES);
  if (!read.ok) {
    return NextResponse.json({ error: read.reason }, { status: BOUNDED_READ_STATUS[read.reason] });
  }
  let body: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(read.text);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return NextResponse.json({ error: "malformed_json" }, { status: 400 });
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "malformed_json" }, { status: 400 });
  }
  if (Object.keys(body).some((key) => !ALLOWED_FIELDS.has(key))) {
    return NextResponse.json({ error: "unknown_field" }, { status: 400 });
  }
  const { requestId, assignedTo, product, result } = body;
  if (typeof requestId !== "string" || typeof assignedTo !== "string" || (product !== null && !isDataRequestProduct(product))) {
    return NextResponse.json({ error: "invalid_input" }, { status: 400 });
  }
  if (result !== undefined && !isRequestResult(result)) {
    return NextResponse.json({ error: "invalid_input" }, { status: 400 });
  }

  const ip = clientIp(request.headers);
  if (!allowRequest(ip ? `dsr-complete:${ipCounterSubject(ip)}` : "dsr-complete:unknown")) {
    return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  }
  if (!isDatabaseConfigured("intake")) {
    return NextResponse.json({ error: "temporarily_unavailable" }, { status: 503 });
  }

  try {
    const pool = await getPool("intake");
    const close = (db: Parameters<typeof completeDataRequest>[0]) =>
      completeDataRequest(db, { requestId, assignedTo, product, credential: bearer(request) }, { now: new Date() });
    const answer = result === undefined ? { completed: await close(pool) } : await closeWithResult(pool, result, close);
    return NextResponse.json(answer, { status: 200, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof DataRequestUnauthorizedError) {
      return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    }
    if (error instanceof RangeError) {
      return NextResponse.json({ error: "invalid_input" }, { status: 400 });
    }
    // Name only: a driver error can quote the row it was working on.
    console.error("data request completion failed", errorName(error));
    reportError(error, "/api/data-request/complete");
    return NextResponse.json({ error: "temporarily_unavailable" }, { status: 503 });
  }
});
