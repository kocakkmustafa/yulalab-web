import { callCronRoute, cronResponse, type CronCallResult } from "../lib/call-cron-route";
import { purgeEnabled } from "../../src/server/purge-switch";

export const PURGE_DISABLED = "skipped: purge disabled";

/**
 * With YULA_PURGE_ENABLED not exactly "1" (WEB-162) the route is never called:
 * no request leaves the function, so nothing can delete.
 */
export async function runPurgeDaily(
  env: Record<string, string | undefined> = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<CronCallResult | typeof PURGE_DISABLED> {
  if (!purgeEnabled(env)) {
    console.log("cron /api/purge: skipped: purge disabled (YULA_PURGE_ENABLED is not 1)");
    return PURGE_DISABLED;
  }
  return callCronRoute("/api/purge", env, fetchImpl);
}

/**
 * Daily retention purge, 01:00 UTC = 04:00 Europe/Istanbul (same hour as vercel.json).
 * WEB-104: alarm / error / unauthorized / misconfigured answer 500 (a re-run only deletes
 * rows that are already due, so it cannot delete twice; misconfigured sent no request);
 * ok and skipped answer 200. Switch off stays 200 "skipped: purge disabled".
 */
export default async function handler(): Promise<Response> {
  const result = await runPurgeDaily();
  if (result === PURGE_DISABLED) return new Response(result, { status: 200 });
  return cronResponse(result, "all");
}

export const config = { schedule: "0 1 * * *" };
