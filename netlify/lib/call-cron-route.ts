/**
 * Calls one of the site's cron routes (`/api/mail`, `/api/purge`) from a
 * Netlify scheduled function. `vercel.json` crons do not run on Netlify, so
 * this is the Netlify-side scheduler (WEB-P0-07b).
 *
 * Reads two environment NAMES, never prints their values: `CRON_SECRET` (the
 * same bearer the routes check) and `URL` (the site's primary URL, set by
 * Netlify). With either missing it does nothing, so the function is inert until
 * the founder sets CRON_SECRET in the Netlify UI.
 *
 * The routes answer 503 when something is skipped, blocked, dead or failed on
 * purpose (a monitor must notice); here that becomes a `console.error` line in
 * the function log with the status only, no body (a body can point at a person).
 */
export type CronCallResult = "skipped" | "ok" | "alarm" | "unauthorized" | "error";

/**
 * WEB-058 (K-H3): the mail outbox only fills while the lead and data-request
 * forms are open. With `LEADS_ENABLED` anything but "1" (the same switch the
 * routes use, see src/server/lead-surface.ts) the scheduled mail drain returns
 * before it opens a connection to the site, so a closed site is not woken up
 * (and billed) every hour just to learn there is nothing to send. A missing
 * variable counts as closed: the safe direction is "no call".
 */
export function mailDrainEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.LEADS_ENABLED === "1";
}

export async function callCronRoute(
  path: "/api/mail" | "/api/purge",
  env: Record<string, string | undefined> = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<CronCallResult> {
  const secret = env.CRON_SECRET;
  const base = env.URL;
  if (!secret || !base) {
    console.log(`cron ${path}: skipped (CRON_SECRET or URL not set)`);
    return "skipped";
  }
  try {
    const res = await fetchImpl(new URL(path, base), {
      method: "GET",
      headers: { authorization: `Bearer ${secret}` },
      redirect: "error",
      signal: AbortSignal.timeout(25_000),
    });
    if (res.status === 200) return "ok";
    if (res.status === 401) {
      console.error(`cron ${path}: 401 (CRON_SECRET differs between the function and the route)`);
      return "unauthorized";
    }
    console.error(`cron ${path}: status ${res.status}`);
    return "alarm";
  } catch (error) {
    console.error(`cron ${path}: request failed`, error instanceof Error ? error.name : "unknown");
    return "error";
  }
}
