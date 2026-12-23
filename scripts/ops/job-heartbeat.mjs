#!/usr/bin/env node
/**
 * WEB-104 C: "the expected run did not happen" alarm for scheduled GitHub Actions jobs.
 *
 * After the Cloudflare switch the site's scheduled jobs run as GitHub Actions workflows (the
 * mail drain first, YENI-25). A failing run is already red and GitHub mails the repository
 * owner. What nobody notices is a run that never starts: GitHub delays or drops scheduled
 * runs under load, and a workflow can be disabled by hand. This script reads the run history
 * GitHub already keeps (no database, no secret: only the workflow token with `actions: read`)
 * and exits 1, which turns the heartbeat workflow red, when a watched workflow
 *   - is not `active` (for example disabled by hand),
 *   - has had no scheduled run within its allowed gap,
 *   - never ran although its schedule is older than that gap, or
 *   - still exists but has no active `cron:` line any more (`unscheduled`).
 * Not caught: GitHub's 60-day inactivity stop of a public repository's schedules, because it
 * stops this watcher too; the outer check is the external uptime alarm (WEB-007).
 *
 * A watched workflow whose file does not exist is reported as `not_scheduled` (green). So the
 * watcher is harmless before the scheduled job lands and switches itself on when it does.
 * tests/job-heartbeat.test.ts pins that every scheduled workflow in .github/workflows (except
 * this watcher) is listed in WATCHED.
 *
 * Output: one line per watched workflow (result word, workflow file, age, detail); no token, no
 * run log, no request body. The token goes only into the Authorization header.
 *
 * YL-077: with YULA_JOB_ALARM_ENABLED exactly "1" this command runs scripts/ops/job-alarm.mjs instead: one alarm per
 * event in a private repository, the ages of the site's own queue, and "well again". Off by default; off, everything
 * above is unchanged. docs/operations/job-alarms.md.
 *
 * Usage (repository root): GITHUB_REPOSITORY=owner/repo GITHUB_TOKEN=… node scripts/ops/job-heartbeat.mjs
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Workflows whose scheduled runs must keep happening, with the longest gap allowed between two. */
export const WATCHED = [
  // YL-061a: the mail drain workflow is now the 6-hourly BACKUP (`17 */6 * * *`) of the Cloudflare
  // timer. One dropped slot (12 h) plus a late next start (gaps of 218 and 283 min were seen on the
  // hourly cron) is not an incident; two dropped slots in a row (18 h or more) are.
  { workflow: "mail-drain.yml", maxGapMinutes: 1000 },
  // YL-077: without a schedule they are `manual` (green). Whoever adds the `cron:`
  // line also takes `manualUntilScheduled` out (a test forces it): from then on a lost cron line is red.
  // `maxSuccessAgeMinutes` is read by the alarm (job-alarm.mjs): a job may start on time and still never succeed.
  // Backup: the roadmap warns at 20 h, which needs two runs a day. The others run daily: a day plus a late start.
  { workflow: "purge-db.yml", maxGapMinutes: 1800, maxSuccessAgeMinutes: 1800, manualUntilScheduled: true },
  { workflow: "db-backup.yml", maxGapMinutes: 1200, maxSuccessAgeMinutes: 1200, manualUntilScheduled: true },
  { workflow: "record-dates.yml", maxGapMinutes: 1800, maxSuccessAgeMinutes: 1800 },
  { workflow: "store-readback.yml", maxGapMinutes: 1800, maxSuccessAgeMinutes: 1800, manualUntilScheduled: true },
  // YL-110: daily; it stays red from the day of the renewal until security.txt is renewed.
  { workflow: "renewal-watch.yml", maxGapMinutes: 1800, maxSuccessAgeMinutes: 1800 },
];

/** This watcher's own file: it is scheduled, but it cannot watch itself. */
export const SELF = "job-heartbeat.yml";

const RED = new Set(["disabled", "missed", "never_ran", "unscheduled", "api_error"]);

/** Uncommented `cron:` expressions of a workflow file (plain text, no YAML dependency). */
export function activeCrons(text) {
  const out = [];
  for (const line of text.split("\n")) {
    if (/^\s*#/.test(line)) continue;
    const m = /^\s*-?\s*cron:\s*['"]?([^'"#]+?)['"]?\s*(#.*)?$/.exec(line);
    if (m) out.push(m[1].trim());
  }
  return out;
}

function minutesBetween(later, earlier) {
  return Math.floor((later.getTime() - earlier.getTime()) / 60_000);
}

/**
 * Pure verdict for one watched workflow.
 * @param {{ workflow: string, maxGapMinutes: number, manualUntilScheduled?: boolean }} entry
 * @param {{ scheduled: boolean, present?: boolean,
 *           info?: { state?: string, created_at?: string, updated_at?: string } | null,
 *           latestRun?: { created_at?: string, conclusion?: string | null, status?: string } | null,
 *           now: Date }} facts  `present`: the workflow file exists in the tree (default true).
 * @returns {{ workflow: string, result: string, ageMinutes: number | null, detail: string }}
 */
export function evaluate(entry, { scheduled, present = true, info = null, latestRun = null, now }) {
  const base = { workflow: entry.workflow, ageMinutes: null };
  if (!scheduled && present === false) return { ...base, result: "not_scheduled", detail: "workflow file not in the tree yet: nothing to expect" };
  if (!scheduled && entry.manualUntilScheduled) return { ...base, result: "manual", detail: "started by hand only, no schedule yet: nothing to expect" };
  if (!scheduled) return { ...base, result: "unscheduled", detail: "watched workflow has no active cron: remove it from WATCHED on purpose or restore the schedule" };
  if (!info) return { ...base, result: "api_error", detail: "workflow not readable through the API" };
  if (info.state !== "active") return { ...base, result: "disabled", detail: `workflow state is ${info.state ?? "unknown"}` };
  if (!latestRun || !latestRun.created_at) {
    const stamps = [info.created_at, info.updated_at].filter(Boolean).map((s) => new Date(s));
    const since = stamps.length ? new Date(Math.max(...stamps.map((d) => d.getTime()))) : null;
    const age = since ? minutesBetween(now, since) : null;
    if (age !== null && age <= entry.maxGapMinutes) {
      return { ...base, ageMinutes: age, result: "waiting_first_run", detail: `schedule is ${age} min old, first run not due yet` };
    }
    return { ...base, ageMinutes: age, result: "never_ran", detail: `no scheduled run at all (allowed gap ${entry.maxGapMinutes} min)` };
  }
  const age = minutesBetween(now, new Date(latestRun.created_at));
  const last = latestRun.status === "completed" ? latestRun.conclusion ?? "unknown" : latestRun.status ?? "unknown";
  if (age > entry.maxGapMinutes) {
    return { ...base, ageMinutes: age, result: "missed", detail: `last scheduled run ${age} min ago (allowed ${entry.maxGapMinutes}); it ended ${last}` };
  }
  // A failed run is red on its own and GitHub mails the owner; here it is only named.
  return { ...base, ageMinutes: age, result: "ok", detail: `last scheduled run ${age} min ago, ${last}` };
}

export function isRed(verdict) {
  return RED.has(verdict.result);
}

/** A 403 that is a rate limit (GitHub's secondary limit answers 403), not a permission problem. */
function rateLimited(res) {
  return res.status === 403 && (res.headers.get("retry-after") !== null || res.headers.get("x-ratelimit-remaining") === "0");
}

/** GET a GitHub API path with one retry on 429, a rate-limit 403, 5xx or a network error. Returns parsed JSON or null. */
export async function apiGet(apiPath, { token, fetchImpl, sleep }) {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await fetchImpl(`https://api.github.com${apiPath}`, {
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${token}`,
          "x-github-api-version": "2022-11-28",
          "user-agent": "yulalab-job-heartbeat",
        },
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
      });
      if (res.status === 200) return await res.json();
      if (res.status !== 429 && res.status < 500 && !rateLimited(res)) return null;
    } catch {
      // network error: retried once, then reported as api_error
    }
    if (attempt === 1) await sleep(5_000);
  }
  return null;
}

/** Collect facts for every watched workflow and return the verdicts. */
export async function check({
  root,
  repo,
  token,
  now = new Date(),
  fetchImpl = fetch,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  watched = WATCHED,
}) {
  const verdicts = [];
  for (const entry of watched) {
    const file = path.join(root, ".github", "workflows", entry.workflow);
    const present = existsSync(file);
    const scheduled = present && activeCrons(readFileSync(file, "utf8")).length > 0;
    if (!scheduled) {
      verdicts.push(evaluate(entry, { scheduled, present, now }));
      continue;
    }
    const id = encodeURIComponent(entry.workflow);
    const info = await apiGet(`/repos/${repo}/actions/workflows/${id}`, { token, fetchImpl, sleep });
    let latestRun = null;
    if (info && info.state === "active") {
      const runs = await apiGet(`/repos/${repo}/actions/workflows/${id}/runs?event=schedule&per_page=1`, { token, fetchImpl, sleep });
      if (!runs || !Array.isArray(runs.workflow_runs)) {
        verdicts.push({ workflow: entry.workflow, result: "api_error", ageMinutes: null, detail: "run list not readable through the API" });
        continue;
      }
      latestRun = runs.workflow_runs[0] ?? null;
    }
    verdicts.push(evaluate(entry, { scheduled, info, latestRun, now }));
  }
  return verdicts;
}

export function formatVerdicts(verdicts) {
  return verdicts.map((v) => `${v.result}\t${v.workflow}\t${v.ageMinutes ?? "-"} min\t${v.detail}`).join("\n");
}

async function main() {
  const repo = process.env.GITHUB_REPOSITORY ?? "";
  const token = process.env.GITHUB_TOKEN ?? "";
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !token) {
    console.error("job-heartbeat: GITHUB_REPOSITORY (owner/repo) and GITHUB_TOKEN are required (names only).");
    process.exit(2);
  }
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
  if (process.env.YULA_JOB_ALARM_ENABLED === "1") {
    const { runAlarm } = await import("./job-alarm.mjs");
    // This log is public: an unexpected error is one fixed sentence, never its text.
    process.exitCode = await runAlarm({ root, repo, token }).catch(() => {
      console.error("::error::job-alarm: stopped by an unexpected error");
      return 1;
    });
    return;
  }
  const verdicts = await check({ root, repo, token });
  const table = formatVerdicts(verdicts);
  console.log(table);
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) {
    const rows = verdicts.map((v) => `| ${v.result} | \`${v.workflow}\` | ${v.ageMinutes ?? "-"} | ${v.detail} |`);
    appendFileSync(summary, ["| result | workflow | age (min) | detail |", "| --- | --- | --- | --- |", ...rows, ""].join("\n"));
  }
  const red = verdicts.filter(isRed);
  if (red.length) {
    for (const v of red) console.error(`::error::job-heartbeat: ${v.workflow} ${v.result} (${v.detail})`);
    process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // Not awaited: job-alarm.mjs imports this file, and would wait for ever for a module that itself waits for it.
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
