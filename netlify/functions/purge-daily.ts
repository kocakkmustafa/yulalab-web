import { callCronRoute, cronResponse } from "../lib/call-cron-route";

/**
 * Daily retention purge, 01:00 UTC = 04:00 Europe/Istanbul (same hour as vercel.json).
 * WEB-104: alarm / error / unauthorized answer 500 (a re-run only deletes rows that
 * are already due, so it cannot delete twice); ok and skipped answer 200.
 */
export default async function handler(): Promise<Response> {
  const result = await callCronRoute("/api/purge");
  return cronResponse(result, "all");
}

export const config = { schedule: "0 1 * * *" };
