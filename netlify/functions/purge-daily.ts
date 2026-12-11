import { callCronRoute } from "../lib/call-cron-route";
import { purgeEnabled } from "../../src/server/purge-switch";

/**
 * With YULA_PURGE_ENABLED not exactly "1" (WEB-162) the route is never called:
 * no request leaves the function, so nothing can delete.
 */
export async function runPurgeDaily(
  env: Record<string, string | undefined> = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  if (!purgeEnabled(env)) {
    console.log("cron /api/purge: skipped: purge disabled (YULA_PURGE_ENABLED is not 1)");
    return "skipped: purge disabled";
  }
  return callCronRoute("/api/purge", env, fetchImpl);
}

/** Daily retention purge, 01:00 UTC = 04:00 Europe/Istanbul (same hour as vercel.json). */
export default async function handler(): Promise<Response> {
  const result = await runPurgeDaily();
  return new Response(result, { status: 200 });
}

export const config = { schedule: "0 1 * * *" };
