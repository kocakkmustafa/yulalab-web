import { NextResponse } from "next/server";
import { buildSha } from "@/server/platform";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Light liveness probe (WEB-182). Touches no database, no secret and no
 * network; only reports the build SHA when the provider exposes one.
 */
export function GET(): Response {
  return NextResponse.json({ ok: true, sha: buildSha() }, { status: 200, headers: { "Cache-Control": "no-store" } });
}
