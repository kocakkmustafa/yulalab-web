import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import worker, { REQUEST_TIMEOUT_MS, triggerMailDrain } from "../workers/mail-trigger/src/index";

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
