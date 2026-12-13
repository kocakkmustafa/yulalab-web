import { callCronRoute, cronResponse, mailDrainEnabled } from "../lib/call-cron-route";

/**
 * Safety-net drain of the lead / data-request mail outbox, once an hour
 * (WEB-P0-07b; WEB-058 lowered it from every 15 minutes). While the forms are
 * closed (`LEADS_ENABLED` is not "1") it returns without calling the site.
 */
export default async function handler(): Promise<Response> {
  if (!mailDrainEnabled()) {
    console.log("cron /api/mail: skipped (LEADS_ENABLED is not 1: forms are closed, nothing to drain)");
    return new Response("skipped", { status: 200 });
  }
  const result = await callCronRoute("/api/mail");
  // WEB-104: only `unauthorized` and `misconfigured` are 500 here (no work was done, so a
  // re-run cannot send twice); see cronStatus for why alarm / error stay 200 for the mail drain.
  return cronResponse(result, "no-side-effects");
}

export const config = { schedule: "0 * * * *" };
