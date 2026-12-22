import { errorName } from "../../src/server/error-report";

/**
 * Calls one of the site's cron routes (`/api/mail`, `/api/purge`) from a
 * Netlify scheduled function. `vercel.json` crons do not run on Netlify, so
 * this is the Netlify-side scheduler (WEB-P0-07b).
 *
 * Reads two environment NAMES, never prints their values: `CRON_SECRET` (the
 * same bearer the routes check; mail prefers `MAIL_CRON_SECRET`) and `URL` (the
 * site's primary URL, set by Netlify). The callers only reach this function when
 * their job is switched on (`purgeEnabled` / `mailDrainEnabled`); if the secret
 * or `URL` is then missing it makes no request and answers `misconfigured`
 * (WEB-104 B), which the scheduled function turns into a 500. While a job is
 * switched off the callers return before this function (200, unchanged).
 *
 * The routes answer 503 when something is skipped, blocked, dead or failed on
 * purpose (a monitor must notice); here that becomes a `console.error` line in
 * the function log with the status only, no body (a body can point at a person).
 */
export type CronCallResult = "skipped" | "ok" | "alarm" | "unauthorized" | "error" | "misconfigured";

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
 * - `ok` and `skipped` stay `200` (`skipped`: the job is switched off, which
 *   is not a failure).
 * - `misconfigured` is `500` under both policies: the job is on but the secret
 *   or `URL` is missing, no request was sent, so a re-run cannot do anything twice.
 * - `"all"`: every other outcome is `500`. Only for a route whose second run is
 *   harmless (the purge: deleting rows that are already gone removes nothing).
 * - `"no-side-effects"`: only `unauthorized` (and `misconfigured`) is `500`. The route refuses a wrong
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
  return result === "unauthorized" || result === "misconfigured" ? 500 : 200;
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
    // Names only, never values. No request is sent.
    const missing = [
      ...(secret ? [] : [path === "/api/mail" ? "MAIL_CRON_SECRET or CRON_SECRET" : "CRON_SECRET"]),
      ...(base ? [] : ["URL"]),
    ].join(", ");
    console.error(`cron ${path}: misconfigured (missing: ${missing})`);
    return "misconfigured";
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
    console.error(`cron ${path}: request failed`, errorName(error));
    return "error";
  }
}
