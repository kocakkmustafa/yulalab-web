import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/health/jobs/route";
import { getPool } from "@/server/db";

/** YL-077: the guard and the fixed words of /api/health/jobs. The numbers themselves: tests/job-alarm-chain.test.ts. */
const query = vi.fn();
vi.mock("@/server/db", () => ({ getPool: vi.fn(() => ({ query })) }));

const SECRET = "health-secret-for-tests";
const ROW = { waiting: 12, summary: null, held: null, last_sent: 3, overdue: null };
const ask = (authorization?: string, url = "https://yulalab.com/api/health/jobs") =>
  GET(new Request(url, authorization ? { headers: { authorization } } : {}));

beforeEach(() => {
  vi.stubEnv("YULA_HEALTH_SECRET", SECRET);
  vi.stubEnv("CRON_SECRET", "cron-secret-for-tests");
  vi.stubEnv("YULA_PURGE_ENABLED", "");
  query.mockReset().mockResolvedValue({ rows: [ROW] });
  vi.mocked(getPool).mockClear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("GET /api/health/jobs", () => {
  it("is closed while no secret is set, and opens no connection", async () => {
    vi.stubEnv("YULA_HEALTH_SECRET", "");
    for (const value of [undefined, "Bearer ", `Bearer ${SECRET}`]) {
      const res = await ask(value);
      expect([res.status, await res.json()]).toEqual([503, { ok: false, status: "disabled" }]);
    }
    expect(getPool).not.toHaveBeenCalled();
  });

  it.each([undefined, "", SECRET, "Bearer nope", `Bearer ${SECRET} `.replace(/ $/, "x"), "Bearer cron-secret-for-tests", `bearer ${SECRET}`])("refuses %j before any connection", async (value) => {
    const res = await ask(value);
    expect([res.status, await res.json()]).toEqual([401, { ok: false, status: "unauthorized" }]);
    expect(getPool).not.toHaveBeenCalled();
  });

  it("does not take the secret from the address", async () => {
    expect((await ask(undefined, `https://yulalab.com/api/health/jobs?secret=${SECRET}`)).status).toBe(401);
  });

  it("answers ages only, read with the mail login, and is never stored", async () => {
    const res = await ask(`Bearer ${SECRET}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({
      ok: true, jobs: { mail: { waiting: 12, summary: null, held: null, lastSent: 3 }, purge: { on: false, overdue: null } },
    });
    expect(vi.mocked(getPool).mock.calls).toEqual([["mail"]]);
  });

  it("says whether the deletion is switched on, so that off is not taken for late", async () => {
    vi.stubEnv("YULA_PURGE_ENABLED", "1");
    expect((await (await ask(`Bearer ${SECRET}`)).json()).jobs.purge.on).toBe(true);
  });

  const unavailable = { ok: false, status: "ages_unavailable" };
  it.each([
    ["a refused right", () => query.mockRejectedValue(Object.assign(new Error("permission denied for eve@example.test"), { code: "42501" }))],
    ["no row", () => query.mockResolvedValue({ rows: [] })],
    ["a missing column", () => query.mockResolvedValue({ rows: [{ ...ROW, held: undefined }] })],
    ["another type", () => query.mockResolvedValue({ rows: [{ ...ROW, waiting: "12" }] })],
    ["no login configured", () => vi.mocked(getPool).mockImplementationOnce(() => { throw new Error("postgres://u:p@host/db"); })],
  ])("%s is one fixed answer, never `nothing waits`", async (_, arrange) => {
    arrange();
    const res = await ask(`Bearer ${SECRET}`);
    expect([res.status, await res.json(), res.headers.get("cache-control")]).toEqual([503, unavailable, "no-store"]);
  });

  it("gives up after three seconds", async () => {
    vi.useFakeTimers();
    query.mockReturnValue(new Promise(() => undefined));
    const answer = ask(`Bearer ${SECRET}`);
    await vi.advanceTimersByTimeAsync(3000);
    expect(await (await answer).json()).toEqual(unavailable);
  });
});
