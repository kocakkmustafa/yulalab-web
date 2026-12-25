import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { withDatabase } from "@/server/database-scope";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const HEADERS = { "Cache-Control": "no-store" };
const DB_TIMEOUT_MS = 3000;

/**
 * Deep health probe (WEB-182). Guarded by its own bearer secret
 * (YULA_HEALTH_SECRET) and by nothing else: no other secret is read, and only
 * the intake pool runs one `SELECT 1`. Bodies are fixed words, never error
 * text or addresses.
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
    const pool = await getPool("intake");
    await Promise.race([
      pool.query("SELECT 1"),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), DB_TIMEOUT_MS);
      }),
    ]);
    return NextResponse.json({ ok: true, status: "ok" }, { status: 200, headers: HEADERS });
  } catch {
    return NextResponse.json({ ok: false, status: "db_unavailable" }, { status: 503, headers: HEADERS });
  } finally {
    if (timer) clearTimeout(timer);
  }
});
