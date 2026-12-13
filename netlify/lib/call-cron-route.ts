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

/**
 * WEB-104: what the scheduled function itself answers. Until now every
 * outcome ended in `200`, so Netlify showed a green run whatever happened.
 *
 * - `ok` and `skipped` stay `200` (inert until the founder sets CRON_SECRET;
 *   a closed site is not a failure).
 * - `"all"`: every other outcome is `500`. Only for a route whose second run is
 *   harmless (the purge: deleting rows that are already gone removes nothing).
 * - `"no-side-effects"`: only `unauthorized` is `500`. The route refuses a wrong
 *   secret before it does any work, so a repeated call cannot do anything twice.
 *   The mail drain's other bad outcomes (`alarm`, `error`) stay `200` HERE on
 *   purpose: those runs may have sent mail or spent a retry attempt on a row,
 *   and Netlify's behaviour when a scheduled function answers 500 is
 *   undocumented (a 2022 community answer says it re-runs up to twice; not
 *   verified). A re-run could send a receipt twice or burn MAX_ATTEMPTS
 *   (src/server/mail.ts) and kill a row for good. Those outcomes are caught by
 *   the database-side heartbeat watcher instead (WEB-104 B/C).
 *
 * The body is only the fixed result word: no secret, no route body, no error text.
 */
export type CronRetryPolicy = "all" | "no-side-effects";

export function cronStatus(result: CronCallResult, policy: CronRetryPolicy): 200 | 500 {
  if (result === "ok" || result === "skipped") return 200;
  if (policy === "all") return 500;
  return result === "unauthorized" ? 500 : 200;
}

export function cronResponse(result: CronCallResult, policy: CronRetryPolicy): Response {
  return new Response(result, { status: cronStatus(result, policy) });
}

export async function callCronRoute(
  path: "/api/mail" | "/api/purge",
  env: Record<string, string | undefined> = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<CronCallResult> {
  // WEB-178: mail prefers MAIL_CRON_SECRET (falls back to CRON_SECRET while the
  // new secret is not set); purge only ever sends CRON_SECRET.
  const secret = path === "/api/mail" ? env.MAIL_CRON_SECRET || env.CRON_SECRET : env.CRON_SECRET;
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
