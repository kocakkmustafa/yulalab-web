import { describe, expect, it, vi } from "vitest";
import { callCronRoute, cronStatus, mailDrainEnabled, type CronCallResult } from "../netlify/lib/call-cron-route";
import mailDrain, { config as mailConfig } from "../netlify/functions/mail-drain";
import purgeDaily, { config as purgeConfig } from "../netlify/functions/purge-daily";

const ENV = { CRON_SECRET: "test-only-secret", URL: "https://example.test" };
const res = (status: number) => Promise.resolve(new Response("{}", { status }));

describe("Netlify scheduled cron callers (WEB-P0-07b)", () => {
  it("answer misconfigured, without a request, when CRON_SECRET or URL is missing (WEB-104 B)", async () => {
    const f = vi.fn();
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await callCronRoute("/api/mail", {}, f as unknown as typeof fetch)).toBe("misconfigured");
    expect(await callCronRoute("/api/mail", { URL: ENV.URL }, f as unknown as typeof fetch)).toBe("misconfigured");
    expect(await callCronRoute("/api/purge", { CRON_SECRET: "x" }, f as unknown as typeof fetch)).toBe("misconfigured");
    expect(f).not.toHaveBeenCalled();
    expect(JSON.stringify(err.mock.calls)).toContain("missing: URL");
    expect(JSON.stringify(err.mock.calls)).not.toContain('"x"');
    err.mockRestore();
  });

  it("calls the route with the bearer secret and no redirects", async () => {
    const f = vi.fn(() => res(200));
    expect(await callCronRoute("/api/mail", ENV, f as unknown as typeof fetch)).toBe("ok");
    const [url, init] = f.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toBe("https://example.test/api/mail");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer test-only-secret");
    expect(init.redirect).toBe("error");
  });

  it("maps 503 to an alarm and 401 to unauthorized without logging the body or secret", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await callCronRoute("/api/mail", ENV, (() => res(503)) as unknown as typeof fetch)).toBe("alarm");
    expect(await callCronRoute("/api/purge", ENV, (() => res(401)) as unknown as typeof fetch)).toBe("unauthorized");
    expect(await callCronRoute("/api/mail", ENV, (() => Promise.reject(new TypeError("boom"))) as unknown as typeof fetch)).toBe("error");
    expect(JSON.stringify(err.mock.calls)).not.toContain("test-only-secret");
    err.mockRestore();
  });

  it("purge-daily never calls the route unless YULA_PURGE_ENABLED is exactly 1 (WEB-162)", async () => {
    const { runPurgeDaily } = await import("../netlify/functions/purge-daily");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    for (const flag of [undefined, "", "true", "0", " 1"]) {
      const f = vi.fn(() => res(200));
      const out = await runPurgeDaily({ ...ENV, YULA_PURGE_ENABLED: flag }, f as unknown as typeof fetch);
      expect(out).toBe("skipped: purge disabled");
      expect(f).not.toHaveBeenCalled();
    }
    const f = vi.fn(() => res(200));
    expect(await runPurgeDaily({ ...ENV, YULA_PURGE_ENABLED: "1" }, f as unknown as typeof fetch)).toBe("ok");
    expect(f).toHaveBeenCalledTimes(1);
    log.mockRestore();
  });

  it("schedules: mail once an hour (WEB-058 safety net), purge once a day", () => {
    expect(mailConfig.schedule).toBe("0 * * * *");
    expect(purgeConfig.schedule).toBe("0 1 * * *");
  });

  it("mail drain is closed unless LEADS_ENABLED is exactly 1 (WEB-058)", () => {
    expect(mailDrainEnabled({})).toBe(false);
    expect(mailDrainEnabled({ LEADS_ENABLED: "0" })).toBe(false);
    expect(mailDrainEnabled({ LEADS_ENABLED: "true" })).toBe(false);
    expect(mailDrainEnabled({ LEADS_ENABLED: "" })).toBe(false);
    expect(mailDrainEnabled({ LEADS_ENABLED: "1" })).toBe(true);
  });

  it("the mail-drain handler does not touch the network while the forms are closed (WEB-058)", async () => {
    const f = vi.fn();
    vi.stubGlobal("fetch", f);
    vi.stubEnv("LEADS_ENABLED", "");
    vi.stubEnv("CRON_SECRET", "test-only-secret");
    vi.stubEnv("URL", "https://example.test");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const response = await mailDrain();
    expect(await response.text()).toBe("skipped");
    expect(f).not.toHaveBeenCalled();
    log.mockRestore();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("the mail-drain handler calls the route once the forms are open (WEB-058)", async () => {
    const f = vi.fn(() => res(200));
    vi.stubGlobal("fetch", f);
    vi.stubEnv("LEADS_ENABLED", "1");
    vi.stubEnv("CRON_SECRET", "test-only-secret");
    vi.stubEnv("URL", "https://example.test");
    const response = await mailDrain();
    expect(await response.text()).toBe("ok");
    expect(response.status).toBe(200);
    expect(f).toHaveBeenCalledTimes(1);
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
});

describe("Netlify scheduled functions answer a failing route with 5xx (WEB-104)", () => {
  const ALL: CronCallResult[] = ["ok", "skipped", "alarm", "unauthorized", "error", "misconfigured"];

  it("purge policy: ok and skipped are 200, every other outcome is 500", () => {
    expect(ALL.map((r) => [r, cronStatus(r, "all")])).toEqual([
      ["ok", 200], ["skipped", 200], ["alarm", 500], ["unauthorized", 500], ["error", 500], ["misconfigured", 500],
    ]);
  });

  it("mail policy: only unauthorized and misconfigured (no work done, a re-run cannot send twice) are 500", () => {
    expect(ALL.map((r) => [r, cronStatus(r, "no-side-effects")])).toEqual([
      ["ok", 200], ["skipped", 200], ["alarm", 200], ["unauthorized", 500], ["error", 200], ["misconfigured", 500],
    ]);
  });

  async function runMail(env: Record<string, string>, f: ReturnType<typeof vi.fn>): Promise<Response> {
    vi.stubGlobal("fetch", f);
    for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      return await mailDrain();
    } finally {
      log.mockRestore();
      err.mockRestore();
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  }

  it("job on + secret or URL missing -> 500 misconfigured, no fetch (purge and mail)", async () => {
    const f = vi.fn();
    const base = { CRON_SECRET: "", MAIL_CRON_SECRET: "", URL: "" };
    for (const env of [
      { ...base, URL: ENV.URL }, // secret missing
      { ...base, CRON_SECRET: ENV.CRON_SECRET }, // URL missing
    ]) {
      const p = await runPurgeWith(f, { ...env, YULA_PURGE_ENABLED: "1" });
      expect([p.status, await p.text()]).toEqual([500, "misconfigured"]);
      const m = await runMail({ ...env, LEADS_ENABLED: "1" }, f);
      expect([m.status, await m.text()]).toEqual([500, "misconfigured"]);
    }
    expect(f).toHaveBeenCalledTimes(0);
  });

  it("job off + secret or URL missing -> 200 skipped, no fetch (live behaviour unchanged)", async () => {
    const f = vi.fn();
    const p = await runPurgeWith(f, { YULA_PURGE_ENABLED: "", CRON_SECRET: "", URL: "" });
    expect([p.status, await p.text()]).toEqual([200, "skipped: purge disabled"]);
    const m = await runMail({ LEADS_ENABLED: "", CRON_SECRET: "", MAIL_CRON_SECRET: "", URL: "" }, f);
    expect([m.status, await m.text()]).toEqual([200, "skipped"]);
    expect(f).toHaveBeenCalledTimes(0);
  });

  async function runPurgeWith(f: ReturnType<typeof vi.fn>, env: Record<string, string>): Promise<Response> {
    vi.stubGlobal("fetch", f);
    for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      return await purgeDaily();
    } finally {
      log.mockRestore();
      err.mockRestore();
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  }

  async function runPurge(upstream: () => Promise<Response>, env: Record<string, string>): Promise<Response> {
    vi.stubGlobal("fetch", vi.fn(upstream));
    vi.stubEnv("YULA_PURGE_ENABLED", "1"); // WEB-163: these cases exercise the open switch
    for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      return await purgeDaily();
    } finally {
      log.mockRestore();
      err.mockRestore();
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  }

  it("purge-daily: route 200 -> 200 ok; 503 -> 500 alarm; 401 -> 500 unauthorized; network error -> 500 error", async () => {
    const [ok, alarm, unauthorized, error] = [
      await runPurge(() => res(200), ENV),
      await runPurge(() => res(503), ENV),
      await runPurge(() => res(401), ENV),
      await runPurge(() => Promise.reject(new TypeError("boom")), ENV),
    ];
    expect([ok.status, await ok.text()]).toEqual([200, "ok"]);
    expect([alarm.status, await alarm.text()]).toEqual([500, "alarm"]);
    expect([unauthorized.status, await unauthorized.text()]).toEqual([500, "unauthorized"]);
    expect([error.status, await error.text()]).toEqual([500, "error"]);
  });

  it("purge-daily handler answers 200 skipped and never calls the route while YULA_PURGE_ENABLED is off (WEB-163)", async () => {
    const f = vi.fn();
    vi.stubGlobal("fetch", f);
    vi.stubEnv("YULA_PURGE_ENABLED", "");
    vi.stubEnv("CRON_SECRET", ENV.CRON_SECRET);
    vi.stubEnv("URL", ENV.URL);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const response = await purgeDaily();
    expect([response.status, await response.text()]).toEqual([200, "skipped: purge disabled"]);
    expect(f).not.toHaveBeenCalled();
    log.mockRestore();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("mail-drain: route 401 -> 500; route 503 or network error -> 200 (no re-run risk); body is only a fixed word", async () => {
    const run = async (upstream: () => Promise<Response>) => {
      vi.stubGlobal("fetch", vi.fn(upstream));
      vi.stubEnv("LEADS_ENABLED", "1");
      vi.stubEnv("CRON_SECRET", ENV.CRON_SECRET);
      vi.stubEnv("URL", ENV.URL);
      const err = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        return await mailDrain();
      } finally {
        err.mockRestore();
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
      }
    };
    const unauthorized = await run(() => res(401));
    const alarm = await run(() => res(503));
    const error = await run(() => Promise.reject(new TypeError("boom")));
    expect([unauthorized.status, await unauthorized.text()]).toEqual([500, "unauthorized"]);
    expect([alarm.status, await alarm.text()]).toEqual([200, "alarm"]);
    expect([error.status, await error.text()]).toEqual([200, "error"]);
  });

  it("the 5xx body never carries the secret, the route body or an error message", async () => {
    const leaky = () => Promise.resolve(new Response(JSON.stringify({ reason: "purge_failed", detail: "password=hunter2 at row 7" }), { status: 503 }));
    const response = await runPurge(leaky, ENV);
    const body = await response.text();
    expect(response.status).toBe(500);
    expect(body).toBe("alarm");
    expect(body).not.toContain(ENV.CRON_SECRET);
    expect(body).not.toContain("hunter2");
    expect(body).not.toContain("purge_failed");
  });
});
