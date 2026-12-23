/**
 * YL-061a: the mail trigger. A Cloudflare scheduled Worker whose job is to call the site's mail
 * drain (`GET /api/mail`) with the mail secret, every 5 minutes. Once a day, behind a switch of its own, it also
 * asks GitHub when our timers there last ran and tells the site (second half of this file). No database, no
 * request handler: nothing on the internet can call this Worker (wrangler.jsonc has no route and
 * `workers_dev: false`). The drain itself allows one active consumer (YL-061b,
 * docs/operations/mail-recovery.md), so this timer and the GitHub backup may overlap.
 *
 * Closed by default. It sends nothing unless ALL of these are set (founder steps,
 * docs/operations/mail-trigger.md):
 *   - secret MAIL_CRON_SECRET (`wrangler secret put`), the same value as MAIL_CRON_SECRET on the site;
 *   - variable MAIL_DRAIN_BASE_URL, the site origin (https, no path), set in the dashboard;
 *   - variable LEADS_ENABLED = "1", set in the dashboard only while the site's forms are open (same
 *     rule as mail-drain.yml). wrangler.jsonc holds no value and keeps dashboard variables.
 * The daily question needs TIMER_WATCH_ENABLED = "1" and TIMER_WATCH_REPOSITORY as well.
 * Only MAIL_CRON_SECRET is ever sent, never the shared cron secret (that one opens the retention
 * route). No dependency: plain TypeScript that wrangler bundles. tests/mail-trigger-worker.test.ts
 * pins all of this.
 */

export interface MailTriggerEnv {
  MAIL_CRON_SECRET?: string;
  MAIL_DRAIN_BASE_URL?: string;
  LEADS_ENABLED?: string;
  TIMER_WATCH_ENABLED?: string;
  TIMER_WATCH_REPOSITORY?: string;
}

export type TriggerOutcome =
  | { called: false; reason: "leads_closed" | "not_configured" }
  | { called: true; status: number };

/** The drain route's own budget is 20 s; the request gets a little more, then it is abandoned. */
export const REQUEST_TIMEOUT_MS = 25_000;
const ORIGIN = /^https:\/\/[A-Za-z0-9.-]+\/?$/;

type Closed = { called: false; reason: "leads_closed" | "not_configured" };

/** The site and the secret for it, or why nothing is called. */
function openSite(env: MailTriggerEnv): Closed | { called: true; origin: string; authorization: string } {
  // While the forms are closed (anything but exactly "1") the outbox cannot fill.
  if (env.LEADS_ENABLED !== "1") return { called: false, reason: "leads_closed" };
  const secret = env.MAIL_CRON_SECRET?.trim();
  const base = env.MAIL_DRAIN_BASE_URL?.trim();
  if (!secret || !base) return { called: false, reason: "not_configured" };
  // A set but malformed origin is a configuration error, not "closed": it fails loudly.
  if (!ORIGIN.test(base)) throw new Error("MAIL_DRAIN_BASE_URL must be an https origin without a path");
  return { called: true, origin: base.replace(/\/$/, ""), authorization: `Bearer ${secret}` };
}

export async function triggerMailDrain(
  env: MailTriggerEnv,
  fetchImpl: typeof fetch = fetch,
): Promise<TriggerOutcome> {
  const site = openSite(env);
  if (!site.called) return site;

  const response = await fetchImpl(`${site.origin}/api/mail`, {
    method: "GET",
    headers: { authorization: site.authorization },
    // A redirect could carry the bearer header to another host: never follow one.
    redirect: "manual",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  // The body is not read: it carries counts only, but nothing here needs it.
  await response.body?.cancel();
  return { called: true, status: response.status };
}

/*
 * YL-030, YL-055: GitHub stops every timer of a public repository after 60 days without a change, our watchers with
 * them, and nothing at GitHub can tell us then. So this Worker asks from outside, once a day, without a key, and hands
 * what it read to the site, which judges it and writes the mail (docs/operations/job-alarms.md). It decides nothing.
 *
 * Closed unless TIMER_WATCH_ENABLED = "1" AND the mail timer above is open: a mail it caused could not leave otherwise.
 */

/** The one run of the 5-minute timer that also asks (UTC). */
export const WATCH_AT = { hour: 6, minute: 25 };
const REPOSITORY = /^[A-Za-z0-9-]{1,39}\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/;
/** Names as the site knows them (WATCHED_TIMERS in src/server/timer-note.ts; the test compares both). */
export const WATCHED_FILES = { heartbeat: "job-heartbeat.yml", backupWatch: "backup-age.yml" } as const;
type Timer = keyof typeof WATCHED_FILES;
const TIMERS = Object.keys(WATCHED_FILES) as Timer[];
/** `run`: the last one GitHub started by itself. `unusable`: no answer, a refusal, or one that says something else. */
type Answer = { kind: "run"; at: string } | { kind: "none" } | { kind: "unusable" };
/** The only words of the site that go into the log. */
const WORDS = ["fine", "not_on_yet", "runs_unwatched", "starting", "no_answer", "mail_queued", "mail_was_queued"];

export type WatchOutcome =
  | Closed
  | { called: false; reason: "off" }
  | { called: true; status: number; github: Record<Timer, number>; words: Record<Timer, string> };

export function isWatchTime(scheduledTime: unknown): boolean {
  if (typeof scheduledTime !== "number") return false;
  const time = new Date(scheduledTime);
  return time.getUTCHours() === WATCH_AT.hour && time.getUTCMinutes() === WATCH_AT.minute;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

/** Reads GitHub's list of timed runs, newest first. A run by hand is another event and is not in it. */
function readRuns(body: unknown): Answer {
  if (!isRecord(body) || !Array.isArray(body.workflow_runs)) return { kind: "unusable" };
  // An empty page next to a count above zero is a broken answer, not "never ran".
  if (body.workflow_runs.length === 0) return { kind: body.total_count === 0 ? "none" : "unusable" };
  const run: unknown = body.workflow_runs[0];
  // created_at stays when somebody starts an old timed run again by hand; updated_at would not.
  if (!isRecord(run) || run.event !== "schedule" || typeof run.created_at !== "string") return { kind: "unusable" };
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(run.created_at) && !Number.isNaN(Date.parse(run.created_at))
    ? { kind: "run", at: run.created_at } : { kind: "unusable" };
}

/** `status` is for the log: 0 means that no whole answer came. */
async function askGitHub(repository: string, file: string, fetchImpl: typeof fetch): Promise<{ status: number; answer: Answer }> {
  let status = 0;
  try {
    const response = await fetchImpl(`https://api.github.com/repos/${repository}/actions/workflows/${file}/runs?event=schedule&per_page=1`, {
      method: "GET",
      // No key: the list is public. GitHub refuses a request without a user agent; ours says nothing about us.
      headers: { accept: "application/vnd.github+json", "user-agent": "timer-watch" },
      redirect: "manual",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    status = response.status;
    if (status !== 200) {
      await response.body?.cancel();
      return { status, answer: { kind: "unusable" } };
    }
    return { status, answer: readRuns(await response.json()) };
  } catch {
    return { status, answer: { kind: "unusable" } };
  }
}

export async function watchTimers(env: MailTriggerEnv, fetchImpl: typeof fetch = fetch): Promise<WatchOutcome> {
  if (env.TIMER_WATCH_ENABLED !== "1") return { called: false, reason: "off" };
  const site = openSite(env);
  if (!site.called) return site;
  const repository = env.TIMER_WATCH_REPOSITORY?.trim() ?? "";
  // Switched on without it, or with a wrong one, is a mistake that must be seen.
  if (!REPOSITORY.test(repository)) throw new Error("TIMER_WATCH_REPOSITORY must be owner/name");

  const [heartbeat, backupWatch] = await Promise.all(TIMERS.map((timer) => askGitHub(repository, WATCHED_FILES[timer], fetchImpl)));
  const response = await fetchImpl(`${site.origin}/api/mail/timers`, {
    method: "POST",
    headers: { authorization: site.authorization, "content-type": "application/json" },
    body: JSON.stringify({ heartbeat: heartbeat.answer, backupWatch: backupWatch.answer }),
    redirect: "manual",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  let said: unknown;
  if (response.status === 200) said = await response.json().catch(() => undefined);
  else await response.body?.cancel();
  const word = (timer: Timer) => {
    const value = isRecord(said) ? said[timer] : undefined;
    return typeof value === "string" && WORDS.includes(value) ? value : "unknown";
  };
  return {
    called: true, status: response.status,
    github: { heartbeat: heartbeat.status, backupWatch: backupWatch.status },
    words: { heartbeat: word("heartbeat"), backupWatch: word("backupWatch") },
  };
}

async function drainRun(env: MailTriggerEnv): Promise<void> {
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
}

async function watchRun(env: MailTriggerEnv): Promise<void> {
  const outcome = await watchTimers(env);
  if (!outcome.called) {
    console.log(`timer-watch skipped: ${outcome.reason}`);
    return;
  }
  for (const timer of TIMERS) console.log(`timer-watch ${timer}: GitHub ${outcome.github[timer]}, site ${outcome.words[timer]}`);
  if (outcome.status !== 200) throw new Error(`timer watch: the site answered ${outcome.status}`);
  if (TIMERS.some((timer) => outcome.words[timer] === "unknown")) throw new Error("timer watch: the site's answer was not understood");
}

export default {
  async scheduled(controller: { scheduledTime?: number }, env: MailTriggerEnv): Promise<void> {
    // The two do not depend on each other: a red mail run must not cost the day's question, nor the other way round.
    const runs = await Promise.allSettled([drainRun(env), ...(isWatchTime(controller.scheduledTime) ? [watchRun(env)] : [])]);
    const failed = runs.flatMap((run) => (run.status === "rejected" ? [run.reason as unknown] : []));
    if (failed.length === 1) throw failed[0];
    if (failed.length) throw new AggregateError(failed, failed.map((error) => (error instanceof Error ? error.message : "unknown error")).join("; "));
  },
};
