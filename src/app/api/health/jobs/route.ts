import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { withDatabase } from "@/server/database-scope";
import { readJobAges } from "@/server/job-ages";
import { purgeEnabled } from "@/server/purge-switch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const HEADERS = { "Cache-Control": "no-store" };
const DB_TIMEOUT_MS = 3000;

/**
 * YL-077: the ages of the timed jobs for the alarm (scripts/ops/job-alarm.mjs). Same guard as /api/health/deep: only
 * YULA_HEALTH_SECRET opens it, and it is checked before any connection is made. Read only, whole minutes and fixed
 * words. Whatever cannot be read is `ages_unavailable`, never "nothing waiting".
 */
function bearerMatches(request: Request, secret: string): boolean {
  const a = Buffer.from(request.headers.get("authorization") ?? "");
  const b = Buffer.from(`Bearer ${secret}`);
  return a.length === b.length && timingSafeEqual(a, b);
}

export const GET = withDatabase(async (request: Request): Promise<Response> => {
  const secret = process.env.YULA_HEALTH_SECRET;
  if (!secret) {
    return NextResponse.json({ ok: false, status: "disabled" }, { status: 503, headers: HEADERS });
  }
  if (!bearerMatches(request, secret)) {
    return NextResponse.json({ ok: false, status: "unauthorized" }, { status: 401, headers: HEADERS });
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const jobs = await Promise.race([
      readJobAges(await getPool("mail"), purgeEnabled()),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), DB_TIMEOUT_MS);
      }),
    ]);
    return NextResponse.json({ ok: true, jobs }, { status: 200, headers: HEADERS });
  } catch {
    return NextResponse.json({ ok: false, status: "ages_unavailable" }, { status: 503, headers: HEADERS });
  } finally {
    if (timer) clearTimeout(timer);
  }
});
