/**
 * YL-061a: the mail trigger. A Cloudflare scheduled Worker whose ONLY job is to call the site's mail
 * drain (`GET /api/mail`) with the mail secret, every 5 minutes. No database, no other route, no
 * request handler: nothing on the internet can call this Worker (wrangler.jsonc has no route and
 * `workers_dev: false`). The drain itself guarantees one active consumer and no second delivery
 * (YL-061b, docs/operations/mail-recovery.md), so this timer and the GitHub backup may overlap.
 *
 * Closed by default. It sends nothing unless ALL of these are set (founder steps,
 * docs/operations/mail-trigger.md):
 *   - secret MAIL_CRON_SECRET (`wrangler secret put`), the same value as MAIL_CRON_SECRET on the site;
 *   - variable MAIL_DRAIN_BASE_URL, the site origin (https, no path), set in the dashboard;
 *   - variable LEADS_ENABLED = "1", set in the dashboard only while the site's forms are open (same
 *     rule as mail-drain.yml). wrangler.jsonc holds no value and keeps dashboard variables.
 * Only MAIL_CRON_SECRET is ever sent, never the shared cron secret (that one opens the retention
 * route). No dependency: plain TypeScript that wrangler bundles. tests/mail-trigger-worker.test.ts
 * pins all of this.
 */

export interface MailTriggerEnv {
  MAIL_CRON_SECRET?: string;
  MAIL_DRAIN_BASE_URL?: string;
  LEADS_ENABLED?: string;
}

export type TriggerOutcome =
  | { called: false; reason: "leads_closed" | "not_configured" }
  | { called: true; status: number };

/** The drain route's own budget is 20 s; the request gets a little more, then it is abandoned. */
export const REQUEST_TIMEOUT_MS = 25_000;
const ORIGIN = /^https:\/\/[A-Za-z0-9.-]+\/?$/;

export async function triggerMailDrain(
  env: MailTriggerEnv,
  fetchImpl: typeof fetch = fetch,
): Promise<TriggerOutcome> {
  // While the forms are closed (anything but exactly "1") the outbox cannot fill.
  if (env.LEADS_ENABLED !== "1") return { called: false, reason: "leads_closed" };
  const secret = env.MAIL_CRON_SECRET?.trim();
  const base = env.MAIL_DRAIN_BASE_URL?.trim();
  if (!secret || !base) return { called: false, reason: "not_configured" };
  // A set but malformed origin is a configuration error, not "closed": it fails loudly.
  if (!ORIGIN.test(base)) throw new Error("MAIL_DRAIN_BASE_URL must be an https origin without a path");

  const response = await fetchImpl(`${base.replace(/\/$/, "")}/api/mail`, {
    method: "GET",
    headers: { authorization: `Bearer ${secret}` },
    // A redirect could carry the bearer header to another host: never follow one.
    redirect: "manual",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  // The body is not read: it carries counts only, but nothing here needs it.
  await response.body?.cancel();
  return { called: true, status: response.status };
}

export default {
  async scheduled(_controller: unknown, env: MailTriggerEnv): Promise<void> {
    const outcome = await triggerMailDrain(env);
    if (!outcome.called) {
      console.log(`mail-trigger skipped: ${outcome.reason}`);
      return;
    }
    console.log(`GET /api/mail: ${outcome.status}`);
    // 200 is drained (or busy: another drain holds the lease). Anything else (401 secret differs,
    // 503 skipped/blocked/failed/dead rows or no database) fails this invocation, so it shows as an
    // error in the Worker's cron events. A failed invocation is not retried by Cloudflare.
    if (outcome.status !== 200) throw new Error(`mail drain answered ${outcome.status}`);
  },
};
