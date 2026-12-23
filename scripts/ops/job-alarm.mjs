/**
 * YL-077: one alarm per event for the timed jobs (mail, deletion, backup, store readback), and one "well again".
 * Started by job-heartbeat.mjs, only while YULA_JOB_ALARM_ENABLED is exactly "1". docs/operations/job-alarms.md.
 *
 * It reads (1) the run history of the watched workflows, (2) the ages the site answers at /api/health/jobs and (3) the
 * last run of the second watcher. An event is one open issue in a PRIVATE repository; the open issue is also the only
 * memory, so a repeated or a double run finds it and stays silent. The relay in that repository mentions the
 * responsible person (GitHub sends the mail). This side checks that the relay really did it.
 *
 * Exit code 1 means "the alarm chain itself is broken" (a value missing, repository away, relay silent, nothing
 * readable), never "a job is late". The log of this public repository names no job and no state: only the fixed
 * sentences of PROBLEMS.
 */
import { apiGet, check, WATCHED } from "./job-heartbeat.mjs";

/** Minutes. Roadmap 6.4: the oldest waiting mail may be 30 min old. The summary goes daily, the deletion runs daily. */
export const LIMITS = { waiting: 30, summary: 26 * 60, overdue: 36 * 60 };
/** A job must stay well this long before its alarm is closed, so that a value around its limit sends no pair every run. */
export const HOLD_MINUTES = 30;
/**
 * An empty queue does not prove that the mail timer runs: the backup run empties it every 6 hours too. So the mail alarm
 * stays open until no mail was late for two backup runs, and a stopped timer is one event instead of four a day.
 */
export const MAIL_HOLD_MINUTES = 12 * 60;
/** The relay answers within seconds; GitHub may start it late. */
export const RELAY_MINUTES = 20;
/** The second watcher runs every 3 hours, GitHub starts it late or drops one. */
export const SECOND_WATCHER_MINUTES = 600;
/** A broken chain turns the run red (GitHub sends one mail per red run) at most this often. */
export const REPEAT_RED_MINUTES = 360;

export const RELAY_BOT = "github-actions[bot]";
export const SECOND_WATCHER = "watch.yml";
const MINUTE = 60_000;

/** The only sentences this module writes to the public log. */
export const PROBLEMS = {
  config: "a value is missing or malformed",
  repository: "the alarm repository is not readable, not private or has its issues closed",
  write: "an alarm could not be written; the next run tries again",
  relay: "the responsible person was not told: no answer of the relay",
  watcher: "the second watcher does not run or is not set up",
  history: "the run history is not readable",
};

const NAMES = {
  site: { what: "Site", text: "The site does not say how old its queues are." },
  mail: { what: "Mail", text: "Mail waits longer than allowed. Most likely the timer of the mail run has stopped, or the mail provider refuses. This alarm closes after 12 hours in which no mail was late." },
  "mail-held": { what: "Mail, a person is needed", text: "At least one mail is not sent any more by itself (docs/operations/mail-recovery.md, step 5)." },
  purge: { what: "Deletion of expired data", text: "Rows past their deletion date are still there." },
  "mail-drain.yml": { what: "Mail, backup run", text: "The backup run of the mail does not run as planned." },
  "purge-db.yml": { what: "Deletion, timed run", text: "The timed run of the deletion does not run or does not succeed." },
  "db-backup.yml": { what: "Backup", text: "There is no fresh backup." },
  "record-dates.yml": { what: "Records that end soon", text: "The look at the last days of our records does not run, or a record has to be renewed." },
  "store-readback.yml": { what: "Store readback", text: "The store readback does not run or does not succeed." },
  "renewal-watch.yml": { what: "Renewal of security.txt", text: "security.txt ends soon and is not renewed, or the check does not run (docs/operations/maintenance.md, \"Renewal\")." },
  drill: { what: "Test alarm", text: "Started by hand. Nothing is broken. It closes by itself." },
};
export const KEYS = Object.keys(NAMES);

const ok = (key) => ({ key, state: "ok", detail: "" });
const bad = (key, detail) => ({ key, state: "bad", detail });
/** Nothing is opened and nothing is closed on it. */
const unknown = (key) => ({ key, state: "unknown", detail: "" });

const isAge = (value) => value === null || (Number.isInteger(value) && value >= 0);

/** The site's answer to states. An answer in any other form counts as no answer. `answer` null: not readable. */
export function siteStates(answer, { purgeScheduled = false } = {}) {
  const mail = answer?.jobs?.mail;
  const purge = answer?.jobs?.purge;
  const valid = answer?.ok === true && mail && purge && typeof purge.on === "boolean"
    && [mail.waiting, mail.summary, mail.held, mail.lastSent, purge.overdue].every(isAge);
  if (!valid) return [bad("site", "no usable answer in three tries"), unknown("mail"), unknown("mail-held"), unknown("purge")];
  const sent = mail.lastSent === null ? "no mail sent yet" : `last mail sent ${mail.lastSent} min ago`;
  const late = (mail.waiting ?? 0) > LIMITS.waiting ? `oldest waiting mail ${mail.waiting} min`
    : (mail.summary ?? 0) > LIMITS.summary ? `oldest mail put off for the daily budget ${mail.summary} min` : null;
  // Switched off on purpose is not late, unless the timed workflow deletes instead of the site.
  const deleting = purge.on || purgeScheduled;
  return [
    ok("site"),
    late ? bad("mail", `${late}, ${sent}`) : ok("mail"),
    mail.held === null ? ok("mail-held") : bad("mail-held", `oldest one stopped ${mail.held} min ago`),
    !deleting ? unknown("purge") : (purge.overdue ?? 0) > LIMITS.overdue ? bad("purge", `oldest row ${purge.overdue} min past its date`) : ok("purge"),
  ];
}

/** Heartbeat verdict and the start of the last good run to a state. `success` undefined: not readable. */
export function workflowState(entry, verdict, success, now) {
  const key = entry.workflow;
  if (["not_scheduled", "manual", "api_error"].includes(verdict.result)) return unknown(key);
  if (verdict.result !== "ok" && verdict.result !== "waiting_first_run") return bad(key, `${verdict.result}: ${verdict.detail}`);
  if (!entry.maxSuccessAgeMinutes || verdict.result === "waiting_first_run") return ok(key);
  if (success === undefined) return unknown(key);
  if (success === null) return bad(key, "it runs, but never succeeded");
  const age = Math.floor((now - new Date(success)) / MINUTE);
  return age > entry.maxSuccessAgeMinutes ? bad(key, `last success ${age} min ago (allowed ${entry.maxSuccessAgeMinutes})`) : ok(key);
}

const marker = (key) => `<!-- yula-alarm:${key} -->`;
const WELL = /\n<!-- well-since:([^ ]+) -->/;
const bodyOf = (key, detail, since) =>
  `${NAMES[key].text}\n\nNow: ${detail}\nFirst seen: ${since}\n\nPlease leave this open: it is closed by itself when the job is well again.\n${marker(key)}`;

/** Reads settings. Returns the names of what is missing or malformed, never a value. */
export function readSettings(env) {
  const settings = {
    site: (env.YULA_JOBS_BASE_URL ?? "").trim().replace(/\/$/, ""),
    secret: env.YULA_HEALTH_SECRET ?? "",
    alarmRepo: (env.YULA_ALARM_REPOSITORY ?? "").trim(),
    alarmToken: env.YULA_ALARM_TOKEN ?? "",
    drill: env.YULA_ALARM_DRILL === "true",
  };
  const missing = [];
  if (!/^https:\/\/[A-Za-z0-9.-]+$/.test(settings.site)) missing.push("YULA_JOBS_BASE_URL");
  if (!settings.secret) missing.push("YULA_HEALTH_SECRET");
  if (!/^[\w.-]+\/[\w.-]+$/.test(settings.alarmRepo)) missing.push("YULA_ALARM_REPOSITORY");
  if (!settings.alarmToken) missing.push("YULA_ALARM_TOKEN");
  return { settings, missing };
}

async function readSite({ site, secret }, { fetchImpl, sleep }) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetchImpl(`${site}/api/health/jobs`, {
        headers: { authorization: `Bearer ${secret}`, "user-agent": "yulalab-job-heartbeat" },
        redirect: "error", // a redirect could carry the secret to another host
        signal: AbortSignal.timeout(15_000),
      });
      if (res.status === 200) return await res.json();
    } catch {
      // tried again, then an event of its own
    }
    if (attempt < 3) await sleep(10_000);
  }
  return null;
}

/** One write, never repeated here: a lost answer may hide a success, and the next run sees what is really there. */
async function write(method, apiPath, body, { token, fetchImpl }) {
  try {
    const res = await fetchImpl(`https://api.github.com${apiPath}`, {
      method,
      headers: {
        accept: "application/vnd.github+json", authorization: `Bearer ${token}`, "content-type": "application/json",
        "x-github-api-version": "2022-11-28", "user-agent": "yulalab-job-heartbeat",
      },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    return res.status === 200 || res.status === 201;
  } catch {
    return false;
  }
}

/** Every open alarm, and those closed within the last day. Null: not readable, and then nothing may be opened. */
async function readAlarms(repo, api, now) {
  const found = [];
  const since = new Date(now - 24 * 60 * MINUTE).toISOString();
  for (const query of ["state=open", `state=closed&since=${since}`]) {
    for (let page = 1; ; page++) {
      const list = await apiGet(`/repos/${repo}/issues?${query}&per_page=100&page=${page}`, api);
      if (!Array.isArray(list) || page > 10) return null;
      for (const issue of list) {
        const key = KEYS.find((k) => (issue.body ?? "").includes(marker(k)));
        if (key && !issue.pull_request && (issue.state === "open" || issue.closed_at >= since)) found.push({ ...issue, key });
      }
      if (list.length < 100) break;
    }
  }
  return found;
}

/** Did the relay tell the person? Only its own account and its own mark count, not a comment of anybody else. */
async function relayed(repo, issue, api) {
  const word = issue.state === "open" ? "opened" : "closed";
  const since = issue.state === "open" ? issue.created_at : issue.closed_at;
  const comments = await apiGet(`/repos/${repo}/issues/${issue.number}/comments?since=${since}&per_page=100`, api);
  return Array.isArray(comments)
    && comments.some((c) => c.user?.login === RELAY_BOT && (c.body ?? "").includes(`<!-- yula-relay:${word} -->`));
}

/**
 * The whole run. Returns the exit code.
 * @param {{ root: string, repo: string, token: string, env?: Record<string, string | undefined>, now?: Date, fetchImpl?: typeof fetch,
 *           watched?: typeof WATCHED, sleep?: (ms: number) => Promise<unknown>, log?: (line: string) => void, error?: (line: string) => void }} options
 */
export async function runAlarm({
  root, repo, token, env = process.env, now = new Date(), fetchImpl = fetch, watched = WATCHED,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = console.log, error = console.error,
}) {
  const problems = new Set();
  const { settings, missing } = readSettings(env);
  const own = { token, fetchImpl, sleep };
  if (missing.length) {
    error(`::error::job-alarm: ${missing.join(", ")}`);
    return finish(new Set(["config"]), { repo, own, now, log, error });
  }
  const api = { token: settings.alarmToken, fetchImpl, sleep };

  // 1) What is true now?
  const verdicts = await check({ root, repo, token, now, fetchImpl, sleep, watched });
  const states = [];
  for (const [i, entry] of watched.entries()) {
    let success;
    if (verdicts[i].result === "ok" && entry.maxSuccessAgeMinutes) {
      const runs = await apiGet(`/repos/${repo}/actions/workflows/${encodeURIComponent(entry.workflow)}/runs?status=success&per_page=1`, own);
      if (Array.isArray(runs?.workflow_runs)) success = runs.workflow_runs[0]?.created_at ?? null;
      else problems.add("history");
    }
    if (verdicts[i].result === "api_error") problems.add("history");
    states.push(workflowState(entry, verdicts[i], success, now));
  }
  const purgeScheduled = watched.some((entry, i) => entry.workflow === "purge-db.yml" && !["not_scheduled", "manual"].includes(verdicts[i].result));
  states.push(...siteStates(await readSite(settings, { fetchImpl, sleep }), { purgeScheduled }));
  states.push(settings.drill ? bad("drill", "started by hand") : ok("drill"));

  // 2) What has been said already? Without that knowledge nothing is written: it could be said twice.
  const target = await apiGet(`/repos/${settings.alarmRepo}`, api);
  const alarms = target?.private === true && target.has_issues === true && !target.archived ? await readAlarms(settings.alarmRepo, api, now) : null;
  if (!alarms) {
    problems.add("repository");
    return finish(problems, { repo, own, now, log, error });
  }

  // 3) Say what is new.
  const issues = `/repos/${settings.alarmRepo}/issues`;
  const send = async (method, apiPath, body) => { if (!(await write(method, apiPath, body, api))) problems.add("write"); };
  for (const { key, state, detail } of states) {
    const open = alarms.filter((a) => a.key === key && a.state === "open");
    if (state === "bad" && open.length === 0) {
      await send("POST", issues, { title: `Timed jobs: ${NAMES[key].what}`, body: bodyOf(key, detail, now.toISOString()) });
    } else if (state === "bad") {
      // The same event goes on: a silent note only if it had looked well in between.
      for (const a of open) if (WELL.test(a.body)) await send("PATCH", `${issues}/${a.number}`, { body: a.body.replace(WELL, "") });
    } else if (state === "ok") {
      for (const a of open) {
        const since = WELL.exec(a.body)?.[1];
        if (!since) await send("PATCH", `${issues}/${a.number}`, { body: `${a.body}\n<!-- well-since:${now.toISOString()} -->` });
        else if (now - new Date(since) >= (key === "mail" ? MAIL_HOLD_MINUTES : HOLD_MINUTES) * MINUTE) await send("PATCH", `${issues}/${a.number}`, { state: "closed", state_reason: "completed" });
      }
    }
  }

  // 4) Did it arrive, and is somebody watching this watcher?
  for (const a of alarms) {
    const age = now - new Date(a.state === "open" ? a.created_at : a.closed_at);
    if (age >= RELAY_MINUTES * MINUTE && !(await relayed(settings.alarmRepo, a, api))) problems.add("relay");
  }
  const second = await apiGet(`/repos/${settings.alarmRepo}/actions/workflows/${SECOND_WATCHER}/runs?status=success&per_page=1`, api);
  const last = second?.workflow_runs?.[0]?.created_at;
  if (!last || now - new Date(last) > SECOND_WATCHER_MINUTES * MINUTE) problems.add("watcher");
  return finish(problems, { repo, own, now, log, error });
}

/**
 * Red when the chain is broken, but not in every run: GitHub sends a mail per red run. If this workflow was red within
 * the last hours the run says so and stays green; the second watcher looks for red runs, not only for silence.
 */
async function finish(problems, { repo, own, now, log, error }) {
  if (problems.size === 0) {
    log("job-alarm: checked; every state is in the private alarm repository");
    return 0;
  }
  for (const p of problems) error(`::error::job-alarm: ${PROBLEMS[p]}`);
  const runs = await apiGet(`/repos/${repo}/actions/workflows/job-heartbeat.yml/runs?status=failure&per_page=1`, own);
  const last = runs?.workflow_runs?.[0]?.created_at;
  if (last && now - new Date(last) < REPEAT_RED_MINUTES * MINUTE) {
    log("job-alarm: already reported by a red run within the last 6 hours");
    return 0;
  }
  return 1;
}
