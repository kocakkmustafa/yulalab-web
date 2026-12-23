import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { activeCrons, check, evaluate, formatVerdicts, isRed, SELF, WATCHED } from "../scripts/ops/job-heartbeat.mjs";

/**
 * WEB-104 C: the "expected run did not happen" alarm for scheduled Actions workflows.
 * Pure verdicts, the API walk with a fake fetch, and plain-text guards on the workflow file.
 */
const ROOT = path.resolve(import.meta.dirname, "..");
const WF_DIR = path.join(ROOT, ".github/workflows");
const NOW = new Date("2026-12-17T12:00:00Z");
const HOURLY = { workflow: "mail-drain.yml", maxGapMinutes: 180 };
const ACTIVE = { state: "active", created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z" };
const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60_000).toISOString();

describe("activeCrons", () => {
  it("reads quoted and unquoted cron lines and skips commented ones", () => {
    const text = ["'on':", "  schedule:", "  - cron: '0 * * * *'", "#  - cron: '5 * * * *'", "    - cron: \"17 2 * * *\" # nightly", "  workflow_dispatch:"].join("\n");
    expect(activeCrons(text)).toEqual(["0 * * * *", "17 2 * * *"]);
  });

  it("finds nothing in a manual-only workflow whose schedule is commented out", () => {
    expect(activeCrons(readFileSync(path.join(WF_DIR, "db-backup.yml"), "utf8"))).toEqual([]);
  });
});

describe("evaluate", () => {
  it("is green and quiet while the watched workflow file is not in the tree yet", () => {
    const v = evaluate(HOURLY, { scheduled: false, present: false, now: NOW });
    expect(v.result).toBe("not_scheduled");
    expect(isRed(v)).toBe(false);
  });

  it("is red when the watched file is there but its cron was removed or commented out", () => {
    const v = evaluate(HOURLY, { scheduled: false, present: true, now: NOW });
    expect(v.result).toBe("unscheduled");
    expect(isRed(v)).toBe(true);
  });

  it("ok when the last scheduled run is inside the allowed gap, whatever its conclusion", () => {
    for (const conclusion of ["success", "failure", "skipped"]) {
      const v = evaluate(HOURLY, { scheduled: true, info: ACTIVE, latestRun: { created_at: minutesAgo(70), status: "completed", conclusion }, now: NOW });
      expect(v.result).toBe("ok");
      expect(v.ageMinutes).toBe(70);
      expect(isRed(v)).toBe(false);
    }
  });

  it("the allowed gap is inclusive; one minute more is a missed run (deliberately missed run raises the alarm)", () => {
    const at = (m: number) => evaluate(HOURLY, { scheduled: true, info: ACTIVE, latestRun: { created_at: minutesAgo(m), status: "completed", conclusion: "success" }, now: NOW });
    expect(at(180).result).toBe("ok");
    const missed = at(181);
    expect(missed.result).toBe("missed");
    expect(isRed(missed)).toBe(true);
    expect(missed.detail).toContain("181 min ago");
  });

  it("a disabled workflow is red at once (inactivity or by hand)", () => {
    for (const state of ["disabled_inactivity", "disabled_manually"]) {
      const v = evaluate(HOURLY, { scheduled: true, info: { ...ACTIVE, state }, latestRun: { created_at: minutesAgo(5), status: "completed", conclusion: "success" }, now: NOW });
      expect(v.result).toBe("disabled");
      expect(isRed(v)).toBe(true);
    }
  });

  it("a fresh schedule waits for its first run; an old one with no run is red", () => {
    const fresh = evaluate(HOURLY, { scheduled: true, info: { ...ACTIVE, updated_at: minutesAgo(30) }, latestRun: null, now: NOW });
    expect(fresh.result).toBe("waiting_first_run");
    expect(isRed(fresh)).toBe(false);
    const old = evaluate(HOURLY, { scheduled: true, info: ACTIVE, latestRun: null, now: NOW });
    expect(old.result).toBe("never_ran");
    expect(isRed(old)).toBe(true);
  });

  it("an unreadable workflow is red (no silent pass)", () => {
    expect(evaluate(HOURLY, { scheduled: true, info: null, now: NOW }).result).toBe("api_error");
  });
});

describe("check (fake GitHub API)", () => {
  function repoWith(files: Record<string, string>): string {
    const root = mkdtempSync(path.join(tmpdir(), "heartbeat-"));
    mkdirSync(path.join(root, ".github/workflows"), { recursive: true });
    for (const [name, text] of Object.entries(files)) writeFileSync(path.join(root, ".github/workflows", name), text);
    return root;
  }
  const scheduled = "'on':\n  schedule:\n  - cron: '0 * * * *'\n";

  function fakeFetch(routes: Record<string, { status: number; body?: unknown; headers?: Record<string, string> }>) {
    const calls: { url: string; auth: string | null }[] = [];
    const impl = async (url: string, init: { headers: Record<string, string> }) => {
      calls.push({ url, auth: init.headers.authorization ?? null });
      const key = Object.keys(routes).find((k) => url.includes(k));
      const r = key ? routes[key] : { status: 404 };
      return new Response(JSON.stringify(r.body ?? {}), { status: r.status, headers: r.headers });
    };
    return { calls, impl: impl as unknown as typeof fetch };
  }
  const noSleep = async () => {};

  it("makes no request while the watched workflow file is absent", async () => {
    const f = fakeFetch({});
    const v = await check({ root: repoWith({}), repo: "o/r", token: "t", now: NOW, fetchImpl: f.impl, sleep: noSleep, watched: [HOURLY] });
    expect(v.map((x) => x.result)).toEqual(["not_scheduled"]);
    expect(f.calls).toHaveLength(0);
  });

  it("asks only for scheduled runs, sends the token as a bearer, and reports a missed run", async () => {
    const f = fakeFetch({
      "/runs?event=schedule&per_page=1": { status: 200, body: { workflow_runs: [{ created_at: minutesAgo(400), status: "completed", conclusion: "success" }] } },
      "/actions/workflows/mail-drain.yml": { status: 200, body: ACTIVE },
    });
    const v = await check({ root: repoWith({ "mail-drain.yml": scheduled }), repo: "o/r", token: "t0k", now: NOW, fetchImpl: f.impl, sleep: noSleep, watched: [HOURLY] });
    expect(v[0].result).toBe("missed");
    expect(f.calls.map((c) => c.url)).toEqual([
      "https://api.github.com/repos/o/r/actions/workflows/mail-drain.yml",
      "https://api.github.com/repos/o/r/actions/workflows/mail-drain.yml/runs?event=schedule&per_page=1",
    ]);
    expect(f.calls.every((c) => c.auth === "Bearer t0k")).toBe(true);
    expect(formatVerdicts(v)).not.toContain("t0k");
  });

  it("retries a 5xx once, then reports api_error (red)", async () => {
    const f = fakeFetch({ "/actions/workflows/mail-drain.yml": { status: 503 } });
    const v = await check({ root: repoWith({ "mail-drain.yml": scheduled }), repo: "o/r", token: "t", now: NOW, fetchImpl: f.impl, sleep: noSleep, watched: [HOURLY] });
    expect(v[0].result).toBe("api_error");
    expect(f.calls).toHaveLength(2);
    expect(isRed(v[0])).toBe(true);
  });

  it("a rate-limit 403 is retried once; a plain 403 (permission) is not", async () => {
    const limited = fakeFetch({ "/actions/workflows/mail-drain.yml": { status: 403, headers: { "retry-after": "1" } } });
    await check({ root: repoWith({ "mail-drain.yml": scheduled }), repo: "o/r", token: "t", now: NOW, fetchImpl: limited.impl, sleep: noSleep, watched: [HOURLY] });
    expect(limited.calls).toHaveLength(2);
    const denied = fakeFetch({ "/actions/workflows/mail-drain.yml": { status: 403 } });
    const v = await check({ root: repoWith({ "mail-drain.yml": scheduled }), repo: "o/r", token: "t", now: NOW, fetchImpl: denied.impl, sleep: noSleep, watched: [HOURLY] });
    expect(denied.calls).toHaveLength(1);
    expect(v[0].result).toBe("api_error");
  });

  it("a watched file without a cron is red and makes no request", async () => {
    const f = fakeFetch({});
    const v = await check({ root: repoWith({ "mail-drain.yml": "'on':\n  workflow_dispatch:\n#  schedule:\n#  - cron: '0 * * * *'\n" }), repo: "o/r", token: "t", now: NOW, fetchImpl: f.impl, sleep: noSleep, watched: [HOURLY] });
    expect(v[0].result).toBe("unscheduled");
    expect(f.calls).toHaveLength(0);
  });

  it("an unreadable run list is red too", async () => {
    const f = fakeFetch({
      "/runs?": { status: 403 },
      "/actions/workflows/mail-drain.yml": { status: 200, body: ACTIVE },
    });
    const v = await check({ root: repoWith({ "mail-drain.yml": scheduled }), repo: "o/r", token: "t", now: NOW, fetchImpl: f.impl, sleep: noSleep, watched: [HOURLY] });
    expect(v[0].result).toBe("api_error");
  });
});

describe("watch list covers every scheduled workflow", () => {
  it("every workflow with an active cron (except the watcher) is in WATCHED", () => {
    const watched = new Set(WATCHED.map((w: { workflow: string }) => w.workflow));
    for (const name of readdirSync(WF_DIR).filter((n) => /\.ya?ml$/.test(n))) {
      if (name === SELF) continue;
      if (activeCrons(readFileSync(path.join(WF_DIR, name), "utf8")).length) expect(watched.has(name), name).toBe(true);
    }
  });

  it("every allowed gap is at least two hours (GitHub starts schedules late) and at most a day", () => {
    // The jobs that run once a day need the day and a late start (gaps up to 283 min were seen): 30 hours, no more.
    const daily = ["purge-db.yml", "record-dates.yml", "renewal-watch.yml", "store-readback.yml"];
    for (const w of WATCHED) {
      expect(w.maxGapMinutes).toBeGreaterThanOrEqual(120);
      expect(w.maxGapMinutes, w.workflow).toBeLessThanOrEqual(daily.includes(w.workflow) ? 1800 : 1440);
    }
  });

  it("a job with a cron line is expected to run: `manualUntilScheduled` stands only on a job without one", () => {
    for (const w of WATCHED as { workflow: string; manualUntilScheduled?: boolean }[]) {
      const crons = activeCrons(readFileSync(path.join(WF_DIR, w.workflow), "utf8")).length;
      expect(Boolean(w.manualUntilScheduled), w.workflow).toBe(crons === 0);
    }
    const manual = evaluate({ ...HOURLY, manualUntilScheduled: true }, { scheduled: false, present: true, now: NOW });
    expect([manual.result, isRed(manual)]).toEqual(["manual", false]);
  });
});

describe("job-heartbeat.yml guard", () => {
  const code = readFileSync(path.join(WF_DIR, SELF), "utf8").split("\n").filter((l) => !/^\s*#/.test(l));
  const text = code.join("\n");

  it("runs on its own schedule and by hand only", () => {
    expect(activeCrons(text)).toHaveLength(1);
    expect(text).toMatch(/^ {2}workflow_dispatch:/m);
    expect(text).not.toMatch(/pull_request|push\s*:|workflow_run/);
  });

  it("the token may read Actions and contents, nothing else", () => {
    const start = code.findIndex((l) => l === "permissions:");
    const block: string[] = [];
    for (let i = start + 1; i < code.length && /^ /.test(code[i]); i++) block.push(code[i].trim());
    expect(block.sort()).toEqual(["actions: read", "contents: read"]);
    expect(code.filter((l) => /^\s*permissions:/.test(l))).toHaveLength(1);
  });

  it("hands over three named secrets only while the alarm is on, calls no site, pins its action by SHA and keeps no credentials", () => {
    const secrets = code.filter((l) => /secrets\b/.test(l)).map((l) => l.trim());
    expect(secrets).toEqual(["YULA_HEALTH_SECRET", "YULA_ALARM_REPOSITORY", "YULA_ALARM_TOKEN"].map(
      (name) => `${name}: \${{ vars.YULA_JOB_ALARM_ENABLED == '1' && secrets.${name} || '' }}`));
    expect(text).not.toMatch(/curl|wget|\/api\//);
    for (const uses of text.match(/uses:\s*\S+/g) ?? []) expect(uses).toMatch(/@[0-9a-f]{40}$/);
    expect(text).toMatch(/persist-credentials: false/);
    expect(text).toMatch(/run: node scripts\/ops\/job-heartbeat\.mjs$/m);
  });
});
