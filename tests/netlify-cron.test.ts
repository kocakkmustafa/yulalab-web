import { describe, expect, it, vi } from "vitest";
import { callCronRoute, mailDrainEnabled } from "../netlify/lib/call-cron-route";
import mailDrain, { config as mailConfig } from "../netlify/functions/mail-drain";
import { config as purgeConfig } from "../netlify/functions/purge-daily";

const ENV = { CRON_SECRET: "test-only-secret", URL: "https://example.test" };
const res = (status: number) => Promise.resolve(new Response("{}", { status }));

describe("Netlify scheduled cron callers (WEB-P0-07b)", () => {
  it("are inert until CRON_SECRET and URL exist", async () => {
    const f = vi.fn();
    expect(await callCronRoute("/api/mail", {}, f as unknown as typeof fetch)).toBe("skipped");
    expect(await callCronRoute("/api/mail", { URL: ENV.URL }, f as unknown as typeof fetch)).toBe("skipped");
    expect(await callCronRoute("/api/purge", { CRON_SECRET: "x" }, f as unknown as typeof fetch)).toBe("skipped");
    expect(f).not.toHaveBeenCalled();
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
    expect(f).toHaveBeenCalledTimes(1);
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
});
