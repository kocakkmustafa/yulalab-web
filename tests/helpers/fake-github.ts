import { relay, watch } from "../../scripts/ops/alarm-repository/alarm.mjs";

/**
 * YL-077: GitHub in memory, as far as the job alarm uses it: the public site repository (run history), the private alarm
 * repository (issues, its two workflows) and the mailbox of the responsible person. The two scripts of the private
 * repository are the real ones; only the network is pretended. An address it does not know is a test error.
 */
export const SITE_REPO = "owner/site";
export const ALARM_REPO = "owner/quiet-place";
export const PERSON = "somebody";
export const TOKENS = { site: "token-of-the-site-workflow", alarm: "token-of-the-alarm-writer", relay: "token-of-the-private-workflow" };
const MINUTE = 60_000;

type Run = { workflow: string; event: string; status: string; conclusion: string | null; created_at: string; display_title: string };
type Comment = { login: string; body: string; created_at: string };
type Issue = { number: number; title: string; body: string; state: string; created_at: string; closed_at: string | null; comments: Comment[] };
type Call = { url: URL; method: string; token: string; body: Record<string, string> | null };

export class FakeGithub {
  now: Date;
  person = PERSON;
  repository: Record<string, unknown> = { private: true, has_issues: true, archived: false };
  issues: Issue[] = [];
  siteRuns: Run[] = [];
  alarmRuns: Run[] = [];
  siteWorkflowState = "active";
  /** The run name of the first watcher. */
  title = "alarm on";
  /** What the person finds in the mailbox. */
  mailbox: string[] = [];
  /** Asked before every call; an answer replaces the real one. */
  broken: (call: Call) => Response | "drop the answer" | undefined = () => undefined;
  relayStopped = false;
  private events: { action: string; issue: Issue }[] = [];
  requests: string[] = [];

  constructor(now: Date) {
    this.now = now;
  }

  addRun(list: Run[], workflow: string, conclusion: string | null, { event = "schedule", minutesAgo = 0 } = {}) {
    list.unshift({ workflow, event, display_title: this.title, status: conclusion ? "completed" : "in_progress", conclusion, created_at: new Date(+this.now - minutesAgo * MINUTE).toISOString() });
    list.sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  open() {
    return this.issues.filter((issue) => issue.state === "open");
  }

  /** The `issues` workflow of the private repository, once per event that waits. A failed run is not repeated by GitHub. */
  async runRelay(): Promise<void> {
    for (const event of this.events.splice(0)) {
      if (!this.relayStopped) await relay({ env: this.privateEnv(), event, fetchImpl: this.fetch }).catch(() => undefined);
    }
  }

  /** The timed workflow of the private repository. */
  async runWatch(): Promise<void> {
    let conclusion = "success";
    try {
      await watch({ env: this.privateEnv(), now: this.now, fetchImpl: this.fetch });
    } catch {
      conclusion = "failure";
    }
    this.addRun(this.alarmRuns, "watch.yml", conclusion);
  }

  privateEnv() {
    return { GITHUB_REPOSITORY: ALARM_REPO, GITHUB_TOKEN: TOKENS.relay, YULA_ALARM_PERSON: this.person, YULA_SITE_REPOSITORY: SITE_REPO };
  }

  private mail(login: string, text: string) {
    // The person's own token writes the alarm: GitHub need not mail that. Only a mention by the bot counts here.
    if (login === "github-actions[bot]" && text.includes(`@${PERSON} `)) this.mailbox.push(text.split("\n")[0].replace(`@${PERSON} `, ""));
  }

  fetch = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(String(input));
    if (url.hostname !== "api.github.com") throw new Error(`unexpected address ${url.hostname}`);
    if (init.redirect !== "error") throw new Error("a redirect could carry a token to another host");
    const token = new Headers(init.headers).get("authorization")?.replace("Bearer ", "") ?? "";
    const call: Call = { url, method: init.method ?? "GET", token, body: init.body ? JSON.parse(String(init.body)) : null };
    this.requests.push(`${call.method} ${url.pathname}`);
    const replaced = this.broken(call);
    if (replaced instanceof Response) return replaced;
    const answer = this.answer(call);
    if (replaced) throw new Error("connection lost after the request");
    return answer;
  };

  private answer({ url, method, token, body }: Call): Response {
    const [, , owner, name, ...rest] = url.pathname.split("/");
    const repo = `${owner}/${name}`;
    const json = (value: unknown, status = 200) => Response.json(structuredClone(value), { status });
    // The site repository is public: every token reads it. The alarm token and the relay token open the private one only.
    if (repo !== SITE_REPO && (repo !== ALARM_REPO || ![TOKENS.alarm, TOKENS.relay].includes(token))) return json({}, 404);
    if (method !== "GET" && repo === SITE_REPO) return json({}, 403);
    const runs = repo === SITE_REPO ? this.siteRuns : this.alarmRuns;

    if (rest.length === 0) return json(this.repository);
    if (rest[0] === "actions" && rest.length === 3) return json({ state: this.siteWorkflowState, created_at: "2026-01-01T00:00:00Z" });
    if (rest[0] === "actions" && rest[3] === "runs") {
      const status = url.searchParams.get("status");
      const event = url.searchParams.get("event");
      const found = runs.filter((run) => run.workflow === rest[2] && (!event || run.event === event) && (!status || run.status === status || run.conclusion === status));
      return json({ workflow_runs: found.slice(0, Number(url.searchParams.get("per_page"))) });
    }
    if (rest[0] !== "issues") throw new Error(`unexpected path ${url.pathname}`);
    const login = token === TOKENS.relay ? "github-actions[bot]" : "owner";
    const at = this.now.toISOString();
    if (rest.length === 1 && method === "GET") {
      const per = Number(url.searchParams.get("per_page"));
      const from = (Number(url.searchParams.get("page") ?? 1) - 1) * per;
      const since = url.searchParams.get("since");
      return json(this.issues.filter((i) => i.state === url.searchParams.get("state") && (!since || (i.closed_at ?? "") >= since)).slice(from, from + per));
    }
    if (rest.length === 1) {
      const issue: Issue = { number: this.issues.length + 1, title: body!.title, body: body!.body, state: "open", created_at: at, closed_at: null, comments: [] };
      this.issues.push(issue);
      this.mail(login, issue.body);
      if (login === "owner") this.events.push({ action: "opened", issue });
      return json(issue, 201);
    }
    const issue = this.issues.find((i) => i.number === Number(rest[1]))!;
    if (rest[2] === "comments" && method === "GET") {
      return json(issue.comments.filter((c) => c.created_at >= url.searchParams.get("since")!).map((c) => ({ body: c.body, user: { login: c.login } })));
    }
    if (rest[2] === "comments") {
      issue.comments.push({ login, body: body!.body, created_at: at });
      this.mail(login, body!.body);
      return json({}, 201);
    }
    if (body!.body) issue.body = body!.body;
    if (body!.state === "closed" && issue.state === "open") {
      Object.assign(issue, { state: "closed", closed_at: at });
      if (login === "owner") this.events.push({ action: "closed", issue });
    }
    return json(issue);
  }
}
