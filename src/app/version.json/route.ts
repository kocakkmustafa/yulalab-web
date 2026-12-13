import { NextResponse } from "next/server";
import { buildSha } from "@/server/platform";

export const runtime = "nodejs";
export const dynamic = "force-static";

/**
 * Build identity (WEB-182). Static: evaluated once at build time. `sha` is
 * null when the provider exposes no commit; `builtAt` is the build clock.
 */
export function GET(): Response {
  return NextResponse.json({ sha: buildSha(), builtAt: new Date().toISOString() });
}
