import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { WATCHED_TIMERS } from "@/server/timer-note";
import worker, { isWatchTime, REQUEST_TIMEOUT_MS, triggerMailDrain, WATCH_AT, WATCHED_FILES, watchTimers } from "../workers/mail-trigger/src/index";

/*
 * YL-061a: the Cloudflare mail trigger. Pins that it is narrow (one route, one secret, no request
 * handler, no binding, no public URL), closed until every founder step is done, and separate from the
 * site's preview Worker. No network: fetch is a fake.
 */
const root = path.resolve(import.meta.dirname, "..");
const dir = path.join(root, "workers/mail-trigger");
const stripJsonc = (text: string) => text.replace(/^\s*\/\/.*$/gm, "");
const config = JSON.parse(stripJsonc(readFileSync(path.join(dir, "wrangler.jsonc"), "utf8"))) as Record<string, unknown>;
const source = readFileSync(path.join(dir, "src/index.ts"), "utf8");

const ready = { MAIL_CRON_SECRET: "test-only-mail-secret", MAIL_DRAIN_BASE_URL: "https://site.example", LEADS_ENABLED: "1" };
function fakeFetch(status = 200) {
  return vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response("{}", { status }));
}
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("closed until every founder step is done", () => {
  it.each([
    [{}, "leads_closed"],
    [{ ...ready, LEADS_ENABLED: "0" }, "leads_closed"],
    [{ ...ready, LEADS_ENABLED: "true" }, "leads_closed"],
    [{ ...ready, MAIL_CRON_SECRET: undefined }, "not_configured"],
    [{ ...ready, MAIL_CRON_SECRET: "  " }, "not_configured"],
    [{ ...ready, MAIL_DRAIN_BASE_URL: "" }, "not_configured"],
  ])("sends no request with %o", async (env, reason) => {
    const fetchImpl = fakeFetch();
    expect(await triggerMailDrain(env, fetchImpl)).toEqual({ called: false, reason });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("the scheduled handler ends quietly when closed (no error, no request)", async () => {
    const fetchImpl = fakeFetch();
    vi.stubGlobal("fetch", fetchImpl);
    vi.spyOn(console, "log").mockImplementation(() => {});
    await expect(worker.scheduled({}, {})).resolves.toBeUndefined();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each(["http://site.example", "https://site.example/api", "https://site.example?x=1", "site.example"])(
    "refuses a malformed origin %s loudly, without a request",
    async (base) => {
      const fetchImpl = fakeFetch();
      await expect(triggerMailDrain({ ...ready, MAIL_DRAIN_BASE_URL: base }, fetchImpl)).rejects.toThrow(/https origin/);
      expect(fetchImpl).not.toHaveBeenCalled();
    },
  );
});

describe("one narrow call", () => {
  it("GETs only /api/mail with the mail secret, follows no redirect and has a deadline", async () => {
    const fetchImpl = fakeFetch();
    expect(await triggerMailDrain({ ...ready, MAIL_DRAIN_BASE_URL: "https://site.example/" }, fetchImpl))
      .toEqual({ called: true, status: 200 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://site.example/api/mail");
    expect(init?.method).toBe("GET");
    expect(init?.headers).toEqual({ authorization: "Bearer test-only-mail-secret" });
    expect(init?.redirect).toBe("manual");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(REQUEST_TIMEOUT_MS).toBeLessThanOrEqual(30_000);
  });

  it("the request deadline is armed with REQUEST_TIMEOUT_MS", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const fetchImpl = fakeFetch();
    await triggerMailDrain(ready, fetchImpl);
    expect(timeout).toHaveBeenCalledWith(REQUEST_TIMEOUT_MS);
    expect(fetchImpl.mock.calls[0][1]?.signal).toBe(timeout.mock.results[0].value);
  });

  it("a non-200 answer fails the invocation so it shows as an error; 200 (also busy) passes", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.stubGlobal("fetch", fakeFetch(503));
    await expect(worker.scheduled({}, ready)).rejects.toThrow("mail drain answered 503");
    vi.stubGlobal("fetch", fakeFetch(401));
    await expect(worker.scheduled({}, ready)).rejects.toThrow("mail drain answered 401");
    vi.stubGlobal("fetch", fakeFetch(302));
    await expect(worker.scheduled({}, ready)).rejects.toThrow("mail drain answered 302");
    vi.stubGlobal("fetch", fakeFetch(200));
    await expect(worker.scheduled({}, ready)).resolves.toBeUndefined();
  });

  it("the source names no other route, no shared cron secret and no database", () => {
    const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    expect([...new Set(code.match(/\/api\/[a-z-]+/g))]).toEqual(["/api/mail"]);
    expect(code).not.toMatch(/\bCRON_SECRET\b(?<!MAIL_CRON_SECRET)|DATABASE|postgres|PURGE|import /i);
    expect(Object.keys(worker)).toEqual(["scheduled"]); // no fetch handler: nothing can call it over HTTP
  });
});

describe("YL-030: the daily question about GitHub's timers", () => {
  const on = { ...ready, TIMER_WATCH_ENABLED: "1", TIMER_WATCH_REPOSITORY: "owner/some.repo" };
  const AT = "2026-12-20T03:40:11Z";
  const run = (more: Record<string, unknown> = {}) => ({ total_count: 9, workflow_runs: [{ event: "schedule", created_at: AT, ...more }] });
  const slot = { scheduledTime: Date.UTC(2026, 11, 23, WATCH_AT.hour, WATCH_AT.minute) };
  type Call = { url: string; init: RequestInit };
  const well = () => Response.json({ heartbeat: "fine", backupWatch: "not_on_yet" });
  /** GitHub's answer for both lists, the site's for the hand-over, and the status of the mail run. */
  function network(github: () => Response, site: () => Response = well, drain = 200) {
    const calls: Call[] = [];
    const impl = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (url.startsWith("https://api.github.com/")) return github();
      return url.endsWith("/timers") ? site() : new Response("{}", { status: drain });
    }) as unknown as typeof fetch;
    const told = () => calls.filter(({ url }) => url.endsWith("/timers")).map(({ init }) => JSON.parse(String(init.body)) as unknown);
    return { calls, impl, told };
  }
  const asked = (calls: Call[]) => calls.filter(({ url }) => url.includes("github"));
  function printed(): string[] {
    const lines: string[] = [];
    vi.spyOn(console, "log").mockImplementation((line: string) => { lines.push(line); });
    return lines;
  }

  it("asks once per workflow, without a key, only for runs that GitHub started; the secret goes to the site alone", async () => {
    const net = network(() => Response.json(run()));
    expect(await watchTimers(on, net.impl)).toEqual({
      called: true, status: 200, github: { heartbeat: 200, backupWatch: 200 }, words: { heartbeat: "fine", backupWatch: "not_on_yet" },
    });
    expect(net.calls).toHaveLength(3);
    expect(asked(net.calls).map(({ url }) => url)).toEqual(Object.values(WATCHED_FILES).map((file) =>
      `https://api.github.com/repos/owner/some.repo/actions/workflows/${file}/runs?event=schedule&per_page=1`));
    for (const { init } of asked(net.calls)) {
      expect(init.headers).toEqual({ accept: "application/vnd.github+json", "user-agent": "timer-watch" });
      expect(init.redirect).toBe("manual");
      expect(init.signal).toBeInstanceOf(AbortSignal);
    }
    const last = net.calls.at(-1)!;
    expect(last.url).toBe("https://site.example/api/mail/timers");
    expect(last.init).toMatchObject({ method: "POST", redirect: "manual", headers: { authorization: "Bearer test-only-mail-secret", "content-type": "application/json" } });
    expect(net.told()).toEqual([{ heartbeat: { kind: "run", at: AT }, backupWatch: { kind: "run", at: AT } }]);
  });

  it.each<[string, () => Response, unknown]>([
    ["no timed run at all", () => Response.json({ total_count: 0, workflow_runs: [] }), { kind: "none" }],
    ["an old timed run started again by hand", () => Response.json(run({ run_attempt: 2, updated_at: "2026-12-23T06:00:00Z" })), { kind: "run", at: AT }],
    ["403", () => Response.json({ message: "rate limit" }, { status: 403 }), { kind: "unusable" }],
    ["429", () => new Response("", { status: 429 }), { kind: "unusable" }],
    ["404", () => Response.json({}, { status: 404 }), { kind: "unusable" }],
    ["500", () => new Response("", { status: 500 }), { kind: "unusable" }],
    ["a redirect", () => new Response(null, { status: 301, headers: { location: "https://elsewhere.example/" } }), { kind: "unusable" }],
    ["no connection", () => { throw new TypeError("fetch failed"); }, { kind: "unusable" }],
    ["no answer in time", () => { throw new DOMException("late", "TimeoutError"); }, { kind: "unusable" }],
    ["not JSON", () => new Response("<html>"), { kind: "unusable" }],
    ["null", () => Response.json(null), { kind: "unusable" }],
    ["no list", () => Response.json({ total_count: 0 }), { kind: "unusable" }],
    ["an empty page although there are runs", () => Response.json({ total_count: 4, workflow_runs: [] }), { kind: "unusable" }],
    ["a run by hand, whatever was asked", () => Response.json(run({ event: "workflow_dispatch" })), { kind: "unusable" }],
    ["a time that is none", () => Response.json(run({ created_at: "2026-13-40T03:40:11Z" })), { kind: "unusable" }],
    ["no time", () => Response.json(run({ created_at: null })), { kind: "unusable" }],
  ])("%s is passed on as what it is", async (_name, answer, expected) => {
    const net = network(answer);
    await watchTimers(on, net.impl);
    expect(net.told()).toEqual([{ heartbeat: expected, backupWatch: expected }]);
  });

  it.each([
    [{ TIMER_WATCH_ENABLED: undefined }, "off"], [{ TIMER_WATCH_ENABLED: "0" }, "off"], [{ TIMER_WATCH_ENABLED: "true" }, "off"],
    [{ LEADS_ENABLED: "0" }, "leads_closed"], [{ MAIL_CRON_SECRET: "" }, "not_configured"],
  ])("closed with %o: nobody is asked", async (change, reason) => {
    const net = network(() => Response.json(run()));
    expect(await watchTimers({ ...on, ...change }, net.impl)).toEqual({ called: false, reason });
    expect(net.calls).toEqual([]);
  });

  it.each(["", "owner", "owner/..", "owner/a/b", "owner/a?x=1", "https://github.com/owner/a", "own er/a"])(
    "switched on with the repository %j: fails loudly, nobody is asked", async (repository) => {
      const net = network(() => Response.json(run()));
      await expect(watchTimers({ ...on, TIMER_WATCH_REPOSITORY: repository }, net.impl)).rejects.toThrow("TIMER_WATCH_REPOSITORY");
      expect(net.calls).toEqual([]);
    });

  it("exactly one of the day's 288 runs asks, and none without a time", () => {
    const runs = Array.from({ length: 288 }, (_, i) => Date.UTC(2026, 11, 23) + i * 300_000);
    expect(runs.filter(isWatchTime)).toEqual([slot.scheduledTime]);
    expect(isWatchTime(undefined)).toBe(false);
  });

  it("in the handler: only at its time, and neither half stops the other", async () => {
    const lines = printed();
    let net = network(() => Response.json(run()));
    vi.stubGlobal("fetch", net.impl);
    await worker.scheduled({ scheduledTime: slot.scheduledTime + 300_000 }, on);
    expect(net.calls.map(({ url }) => url)).toEqual(["https://site.example/api/mail"]);
    await worker.scheduled(slot, ready);
    expect(net.told()).toEqual([]);
    expect(lines).toContain("timer-watch skipped: off");

    net = network(() => Response.json(run()), well, 503);
    vi.stubGlobal("fetch", net.impl);
    await expect(worker.scheduled(slot, on)).rejects.toThrow("mail drain answered 503");
    expect(net.told()).toHaveLength(1);
    expect(lines).toContain("timer-watch heartbeat: GitHub 200, site fine");

    net = network(() => Response.json(run()), () => new Response("", { status: 401 }));
    vi.stubGlobal("fetch", net.impl);
    await expect(worker.scheduled(slot, on)).rejects.toThrow("the site answered 401");
    expect(net.calls.some(({ url }) => url.endsWith("/api/mail"))).toBe(true);

    vi.stubGlobal("fetch", network(() => Response.json(run()), () => new Response("", { status: 503 }), 503).impl);
    await expect(worker.scheduled(slot, on)).rejects.toThrow("mail drain answered 503; timer watch: the site answered 503");
  });

  it("an answer of the site that it does not know fails the run and is not printed", async () => {
    const lines = printed();
    for (const body of [{ heartbeat: "fine", backupWatch: "other words" }, null, { heartbeat: "fine" }]) {
      vi.stubGlobal("fetch", network(() => Response.json(run()), () => Response.json(body)).impl);
      await expect(worker.scheduled(slot, on)).rejects.toThrow("was not understood");
    }
    expect(lines.join(" ")).not.toContain("other words");
  });

  it("asks for the same workflows as the site judges", () => {
    expect(WATCHED_FILES).toEqual(Object.fromEntries(Object.entries(WATCHED_TIMERS).map(([name, { file }]) => [name, file])));
  });
});

describe("wrangler.jsonc: separate, unreachable, secrets by name only", () => {
  it("is its own Worker on a 5-minute timer with no route, domain, public URL or binding", () => {
    expect(config.name).toBe("yulalab-mail-trigger");
    expect(config.main).toBe("src/index.ts");
    expect(config.triggers).toEqual({ crons: ["*/5 * * * *"] });
    expect(config.workers_dev).toBe(false);
    expect(config.preview_urls).toBe(false);
    for (const key of ["route", "routes", "env", "services", "d1_databases", "kv_namespaces", "r2_buckets",
      "hyperdrive", "queues", "durable_objects", "assets", "secrets", "tail_consumers"]) {
      expect(config).not.toHaveProperty(key);
    }
    expect(Object.keys(config).sort()).toEqual(
      ["$schema", "compatibility_date", "keep_vars", "main", "name", "observability", "preview_urls", "triggers", "workers_dev"].sort(),
    );
  });

  it("ships closed: no value in the file, and dashboard variables survive a deploy (keep_vars)", () => {
    expect(config).not.toHaveProperty("vars");
    expect(config.keep_vars).toBe(true);
    expect(readFileSync(path.join(dir, "wrangler.jsonc"), "utf8")).not.toMatch(/"MAIL_CRON_SECRET"\s*:/);
  });

  it("has no package of its own (no dependency) and stays apart from the site's preview Worker", () => {
    expect(readdirSync(dir).sort()).toEqual(["src", "wrangler.jsonc"]);
    const site = JSON.parse(stripJsonc(readFileSync(path.join(root, "wrangler.jsonc"), "utf8").replace(/\/\*[\s\S]*?\*\//g, ""))) as Record<string, unknown>;
    expect(site.name).not.toBe(config.name);
  });
});
