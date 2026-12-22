import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// No database here: the db and purge modules are mocked so the test proves the
// disabled route never reaches them (WEB-162).
const getPool = vi.fn(() => {
  throw new Error("getPool must not be called");
});
const isDatabaseConfigured = vi.fn(() => true);
const purgeAttr = vi.fn();
const purgeLeads = vi.fn();
const purgeOutbox = vi.fn();
const purgeResidue = vi.fn();
const purgeGate = vi.fn();
const purgeCounts = vi.fn();
const purgeSpeed = vi.fn();
const purgeProofs = vi.fn();

vi.mock("@/server/db", () => ({ getPool, isDatabaseConfigured }));
vi.mock("@/server/attribution", () => ({ purgeExpiredAttributions: purgeAttr }));
vi.mock("@/server/leads", () => ({ purgeExpiredLeads: purgeLeads, purgeExpiredOutbox: purgeOutbox }));
vi.mock("@/server/data-requests", () => ({ purgeDataRequestResidue: purgeResidue }));
vi.mock("@/server/purge-request-gate", () => ({ purgeRequestGate: purgeGate }));
vi.mock("@/server/mail-count", () => ({ purgeMailCounts: purgeCounts }));
vi.mock("@/server/field-speed", () => ({ purgeFieldSpeed: purgeSpeed }));
vi.mock("@/server/request-proof", () => ({ purgeRequestProofs: purgeProofs }));

const SECRET = "cron-secret-for-tests";

async function get(auth?: string) {
  const { GET } = await import("@/app/api/purge/route");
  const headers: Record<string, string> = {};
  if (auth) headers.authorization = auth;
  return GET(new Request("https://yulalab.com/api/purge", { headers }));
}

function expectNothingTouched() {
  expect(getPool).not.toHaveBeenCalled();
  expect(isDatabaseConfigured).not.toHaveBeenCalled();
  for (const f of [purgeAttr, purgeLeads, purgeOutbox, purgeResidue, purgeGate, purgeCounts, purgeSpeed, purgeProofs]) expect(f).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.CRON_SECRET = SECRET;
  delete process.env.YULA_PURGE_ENABLED;
});

afterEach(() => {
  delete process.env.CRON_SECRET;
  delete process.env.YULA_PURGE_ENABLED;
});

describe("purge kill switch on /api/purge (WEB-162)", () => {
  it("unset switch + correct secret: 503 purge_disabled, no pool, no delete", async () => {
    const res = await get(`Bearer ${SECRET}`);
    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toEqual({ purged: null, reason: "purge_disabled" });
    expectNothingTouched();
  });

  it.each(["true", "0", " 1", "1 ", "", "yes", "TRUE"])("switch %j counts as off", async (value) => {
    process.env.YULA_PURGE_ENABLED = value;
    const res = await get(`Bearer ${SECRET}`);
    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toEqual({ purged: null, reason: "purge_disabled" });
    expectNothingTouched();
  });

  it("missing or wrong secret is 401 with the switch off and on, and leaks nothing about the switch", async () => {
    for (const value of [undefined, "1"]) {
      if (value === undefined) delete process.env.YULA_PURGE_ENABLED;
      else process.env.YULA_PURGE_ENABLED = value;
      for (const auth of [undefined, "Bearer wrong"]) {
        const res = await get(auth);
        expect(res.status).toBe(401);
        await expect(res.json()).resolves.toEqual({ purged: null, reason: "unauthorized" });
      }
    }
    expectNothingTouched();
  });

  it('switch exactly "1" + correct secret: runs as before', async () => {
    process.env.YULA_PURGE_ENABLED = "1";
    getPool.mockImplementation((() => ({})) as never);
    purgeAttr.mockResolvedValue(2);
    purgeLeads.mockResolvedValue(0);
    purgeOutbox.mockResolvedValue(0);
    purgeResidue.mockResolvedValue({ expired: 0, deleted: 0 });
    purgeCounts.mockResolvedValue(3);
    purgeSpeed.mockResolvedValue(4);
    purgeProofs.mockResolvedValue(5);
    purgeGate.mockResolvedValue({ deleted: 0, salts: 0, overdue: 0, remaining: 0 });
    const res = await get(`Bearer ${SECRET}`);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      purged: 2,
      purgedLeads: 0,
      purgedOutbox: 0,
      expiredVerifications: 0,
      purgedDataRequests: 0,
      gate: { deleted: 0, salts: 0, overdue: 0, remaining: 0 },
      mailCounts: 3,
      speedCounts: 4,
      requestProofs: 5,
    });
    expect(getPool).toHaveBeenCalledWith("purge");
  });
});
