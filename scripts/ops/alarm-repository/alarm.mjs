/**
 * YL-077: the half of the alarm that lives in the PRIVATE alarm repository, because
 *   - GitHub need not mail a person about something done with their own token; a comment of `github-actions[bot]` that
 *     mentions them is somebody else's;
 *   - GitHub stops the schedules of a PUBLIC repository after 60 days without activity, and with them the watcher there.
 * Copied into that repository with relay.yml and watch.yml (docs/operations/job-alarms.md). No dependency, no secret:
 * only that repository's own workflow token. Variables there: YULA_ALARM_PERSON (GitHub name of the responsible person;
 * empty is red) and YULA_SITE_REPOSITORY (owner/name of the site repository).
 *
 *   node alarm.mjs relay   an alarm was opened or closed: tell the person, once
 *   node alarm.mjs watch   does the first watcher still run, and does it run without a fault? Was every open alarm told?
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** The first watcher runs every 15 minutes, but GitHub starts schedules late or drops some: gaps of 283 minutes were seen. */
export const SILENT_MINUTES = 360;
/** Red at most every 6 hours while its chain is broken, and the next run may come such a gap later: over after 12 hours without. */
export const FAULT_MINUTES = 720;
/** `run-name` of the first watcher while YULA_JOB_ALARM_ENABLED is exactly "1". */
export const ALARM_ON = "alarm on";
const WATCHER_MARK = "<!-- yula-alarm:watcher -->";
/** An alarm the relay has not told by then is told by `watch`. */
export const RELAY_MINUTES = 20;
const RELAY_BOT = "github-actions[bot]";
const relayMark = (word) => `<!-- yula-relay:${word} -->`;
const MINUTE = 60_000;

async function api(method, apiPath, { token, fetchImpl }, body) {
  const res = await fetchImpl(`https://api.github.com${apiPath}`, {
    method,
    headers: {
      accept: "application/vnd.github+json", authorization: `Bearer ${token}`,
      "x-github-api-version": "2022-11-28", "user-agent": "yulalab-alarm-relay",
      ...(body ? { "content-type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status !== 200 && res.status !== 201) throw new Error(`GitHub answered ${res.status}`);
  return res.json();
}

function settings(env) {
  const person = (env.YULA_ALARM_PERSON ?? "").trim();
  // Empty on purpose until the founder names somebody. Red, so that "switched on, but nobody is told" cannot happen.
  if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(person)) throw new Error("YULA_ALARM_PERSON names nobody");
  return { person, repo: env.GITHUB_REPOSITORY, token: env.GITHUB_TOKEN };
}

/** `event`: the payload of the `issues` event. */
export async function relay({ env, event, fetchImpl = fetch }) {
  const { person, repo, token } = settings(env);
  if (!(event.issue.body ?? "").includes("<!-- yula-alarm:")) return;
  const word = event.action === "closed" ? "closed" : "opened";
  // Only an alarm that carries the mark of a well job was closed by the watcher.
  const text = word === "opened" ? "Alarm" : event.issue.body.includes("<!-- well-since:") ? "Well again" : "Closed by hand";
  await api("POST", `/repos/${repo}/issues/${event.issue.number}/comments`, { token, fetchImpl },
    { body: `@${person} ${text}: ${event.issue.title}\n${relayMark(word)}` });
}

export async function watch({ env, now = new Date(), fetchImpl = fetch }) {
  const { person, repo, token } = settings(env);
  const site = env.YULA_SITE_REPOSITORY ?? "";
  if (!/^[\w.-]+\/[\w.-]+$/.test(site)) throw new Error("YULA_SITE_REPOSITORY is missing");
  const call = (method, apiPath, body) => api(method, apiPath, { token, fetchImpl }, body);

  const base = `/repos/${site}/actions/workflows/job-heartbeat.yml`;
  const last = async (query) => {
    const { workflow_runs: runs } = await call("GET", `${base}/runs?${query}&per_page=1`);
    if (!Array.isArray(runs)) throw new Error("the run history has another form");
    return { age: runs[0] ? (now - new Date(runs[0].created_at)) / MINUTE : Infinity, title: runs[0]?.display_title };
  };
  const { state } = await call("GET", base);
  // Only a run that reached its end counts: one that hangs until its time limit ends as `cancelled` and checked nothing.
  const ends = [await last("event=schedule&status=success"), await last("event=schedule&status=failure")];
  const newest = ends[0].age <= ends[1].age ? ends[0] : ends[1];
  const fault = (await last("status=failure")).age;
  const reason = state !== "active" ? "it is switched off"
    : newest.age > SILENT_MINUTES ? "it has not finished a run for more than 6 hours"
    // Without its switch it goes on with the old check alone, ends green and asks nothing of the site.
    : newest.title !== ALARM_ON ? "it runs without the alarm (YULA_JOB_ALARM_ENABLED is not 1)"
    : fault < FAULT_MINUTES ? "it reports a fault of the alarm chain (see its last red run)" : null;

  const list = await call("GET", `/repos/${repo}/issues?state=open&per_page=100`);
  const open = list.filter((issue) => (issue.body ?? "").includes(WATCHER_MARK));
  if (reason && open.length === 0) {
    await call("POST", `/repos/${repo}/issues`, {
      title: "Timed jobs: the watcher itself",
      body: `@${person} Alarm: the watcher of the timed jobs needs a look: ${reason}. Until then no other alarm is certain.\n${WATCHER_MARK}`,
    });
  }
  if (!reason) {
    for (const issue of open) {
      // The comment first: if closing fails, the next run says it once more; the other way round it could be lost.
      await call("POST", `/repos/${repo}/issues/${issue.number}/comments`, { body: `@${person} Well again: the watcher of the timed jobs.` });
      await call("PATCH", `/repos/${repo}/issues/${issue.number}`, { state: "closed", state_reason: "completed" });
    }
  }
  // GitHub does not repeat a relay run that failed or never started, so an alarm nobody was told about is told here.
  for (const issue of list) {
    const body = issue.body ?? "";
    if (!body.includes("<!-- yula-alarm:") || body.includes(WATCHER_MARK) || now - new Date(issue.created_at) < RELAY_MINUTES * MINUTE) continue;
    const comments = await call("GET", `/repos/${repo}/issues/${issue.number}/comments?since=${issue.created_at}&per_page=100`);
    if (comments.some((c) => c.user?.login === RELAY_BOT && (c.body ?? "").includes(relayMark("opened")))) continue;
    await call("POST", `/repos/${repo}/issues/${issue.number}/comments`, { body: `@${person} Alarm: ${issue.title}\n${relayMark("opened")}` });
  }
  return reason;
}

async function main() {
  const env = process.env;
  if (process.argv[2] === "relay") await relay({ env, event: JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8")) });
  else if (process.argv[2] === "watch") await watch({ env });
  else throw new Error("usage: node alarm.mjs relay|watch");
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = 13; // Red as well if it ends without having finished; Node says the same of an `await` out here.
  main().then(() => { process.exitCode = 0; }, (error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
