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

/** The first watcher runs every 15 minutes; GitHub starts schedules late or drops some. */
export const SILENT_MINUTES = 240;
/** The first watcher is red at most every 6 hours while its chain is broken, so a fault is over when 8 hours had none. */
export const FAULT_MINUTES = 480;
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
  const text = word === "closed" ? "Well again" : "Alarm";
  await api("POST", `/repos/${repo}/issues/${event.issue.number}/comments`, { token, fetchImpl },
    { body: `@${person} ${text}: ${event.issue.title}\n${relayMark(word)}` });
}

export async function watch({ env, now = new Date(), fetchImpl = fetch }) {
  const { person, repo, token } = settings(env);
  const site = env.YULA_SITE_REPOSITORY ?? "";
  if (!/^[\w.-]+\/[\w.-]+$/.test(site)) throw new Error("YULA_SITE_REPOSITORY is missing");
  const call = (method, apiPath, body) => api(method, apiPath, { token, fetchImpl }, body);

  const base = `/repos/${site}/actions/workflows/job-heartbeat.yml`;
  const age = async (query) => {
    const { workflow_runs: runs } = await call("GET", `${base}/runs?${query}&per_page=1`);
    if (!Array.isArray(runs)) throw new Error("the run history has another form");
    return runs[0] ? (now - new Date(runs[0].created_at)) / MINUTE : Infinity;
  };
  const { state } = await call("GET", base);
  // Only a run that reached its end counts: one that hangs until its time limit ends as `cancelled` and checked nothing.
  const silent = Math.min(await age("event=schedule&status=success"), await age("event=schedule&status=failure"));
  const fault = await age("status=failure");
  const reason = state !== "active" ? "it is switched off"
    : silent > SILENT_MINUTES ? "it has not finished a run for more than 4 hours"
    : fault < FAULT_MINUTES ? "it reports a fault of the alarm chain (see its last red run)" : null;

  const list = await call("GET", `/repos/${repo}/issues?state=open&per_page=100`);
  // GitHub does not repeat a relay run that failed or never started, so an alarm nobody was told about is told here.
  for (const issue of list) {
    const body = issue.body ?? "";
    if (!body.includes("<!-- yula-alarm:") || body.includes(WATCHER_MARK) || now - new Date(issue.created_at) < RELAY_MINUTES * MINUTE) continue;
    const comments = await call("GET", `/repos/${repo}/issues/${issue.number}/comments?since=${issue.created_at}&per_page=100`);
    if (comments.some((c) => c.user?.login === RELAY_BOT && (c.body ?? "").includes(relayMark("opened")))) continue;
    await call("POST", `/repos/${repo}/issues/${issue.number}/comments`, { body: `@${person} Alarm: ${issue.title}\n${relayMark("opened")}` });
  }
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
  return reason;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const env = process.env;
  if (process.argv[2] === "relay") await relay({ env, event: JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8")) });
  else if (process.argv[2] === "watch") await watch({ env });
  else throw new Error("usage: node alarm.mjs relay|watch");
}
