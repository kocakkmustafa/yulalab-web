import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Each retention step of /api/purge runs independently: one failing step is
// reported (503 + failed[]) without cancelling the others, and a clean run
// returns every count.

type Steps = {
  attributions?: () => Promise<number>;
  leads?: () => Promise<number>;
  residue?: () => Promise<{ expired: number; deleted: number }>;
  outbox?: () => Promise<number>;
  gate?: () => Promise<object>;
  mailCounts?: () => Promise<number | null>;
  speedCounts?: () => Promise<number | null>;
  requestProofs?: () => Promise<number | null>;
};

async function call(steps: Steps) {
  vi.resetModules();
  vi.doMock("@/server/db", () => ({ isDatabaseConfigured: () => true, getPool: () => ({}) }));
  vi.doMock("@/server/attribution", () => ({
    purgeExpiredAttributions: steps.attributions ?? (async () => 1),
  }));
  vi.doMock("@/server/leads", () => ({
    purgeExpiredLeads: steps.leads ?? (async () => 2),
    purgeExpiredOutbox: steps.outbox ?? (async () => 4),
  }));
  vi.doMock("@/server/data-requests", () => ({
    purgeDataRequestResidue: steps.residue ?? (async () => ({ expired: 3, deleted: 5 })),
  }));
  vi.doMock("@/server/purge-request-gate", () => ({
    purgeRequestGate: steps.gate ?? (async () => ({ deleted: 6, salts: 7, overdue: 0, remaining: 8 })),
  }));
  vi.doMock("@/server/mail-count", () => ({ purgeMailCounts: steps.mailCounts ?? (async () => 9) }));
  vi.doMock("@/server/field-speed", () => ({ purgeFieldSpeed: steps.speedCounts ?? (async () => 10) }));
  vi.doMock("@/server/request-proof", () => ({ purgeRequestProofs: steps.requestProofs ?? (async () => 11) }));
  const { GET } = await import("@/app/api/purge/route");
  return GET(
    new Request("https://yulalab.com/api/purge", {
      headers: { authorization: "Bearer cron-secret-for-tests" },
    }),
  );
}

describe("GET /api/purge steps", () => {
  beforeEach(() => {
    process.env.CRON_SECRET = "cron-secret-for-tests";
    process.env.YULA_PURGE_ENABLED = "1";
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    delete process.env.CRON_SECRET;
    delete process.env.YULA_PURGE_ENABLED;
    for (const m of ["@/server/db", "@/server/attribution", "@/server/leads", "@/server/data-requests", "@/server/purge-request-gate", "@/server/mail-count", "@/server/field-speed", "@/server/request-proof"]) {
      vi.doUnmock(m);
    }
    vi.restoreAllMocks();
  });

  it("returns every count with 200 when all steps succeed", async () => {
    const res = await call({});
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      purged: 1,
      purgedLeads: 2,
      purgedOutbox: 4,
      expiredVerifications: 3,
      purgedDataRequests: 5,
      gate: { deleted: 6, salts: 7, overdue: 0, remaining: 8 },
      mailCounts: 9,
      speedCounts: 10,
      requestProofs: 11,
    });
  });

  it("the hourly mail counts: a missing table is a step with nothing to do, not a failure", async () => {
    const res = await call({ mailCounts: async () => null });
    expect([res.status, (await res.json()).mailCounts]).toEqual([200, null]);
  });

  it("the weekly speed counts: the same, and their failure alone is a 503 that keeps every other count", async () => {
    const missing = await call({ speedCounts: async () => null });
    expect([missing.status, (await missing.json()).speedCounts]).toEqual([200, null]);
    const failed = await call({ speedCounts: async () => { throw new Error("secret detail"); } });
    expect(failed.status).toBe(503);
    expect(await failed.json()).toMatchObject({ failed: ["speed-counts"], speedCounts: null, purged: 1, mailCounts: 9 });
  });

  it("the proofs of handled data requests: the same", async () => {
    const missing = await call({ requestProofs: async () => null });
    expect([missing.status, (await missing.json()).requestProofs]).toEqual([200, null]);
    const failed = await call({ requestProofs: async () => { throw new Error("secret detail"); } });
    expect(failed.status).toBe(503);
    expect(await failed.json()).toMatchObject({ failed: ["request-proofs"], requestProofs: null, purged: 1, speedCounts: 10 });
  });

  it("reports each failing step by name, keeps the counts that ran, and returns 503", async () => {
    const boom = async () => {
      throw new RangeError("secret detail");
    };
    const res = await call({
      attributions: boom,
      leads: boom,
      residue: boom,
      outbox: boom,
      gate: boom,
      mailCounts: boom,
      speedCounts: boom,
      requestProofs: boom,
    });
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.failed).toEqual(["attributions", "leads", "verifications", "outbox", "gate", "mail-counts", "speed-counts", "request-proofs"]);
    expect(body.purged).toBeNull();
    expect(body.purgedLeads).toBeNull();
    expect(body.expiredVerifications).toBeNull();
    expect(body.purgedOutbox).toBeNull();
    expect(body.gate).toBeNull();
    expect(body.mailCounts).toBeNull();
    expect(body.speedCounts).toBeNull();
    expect(body.requestProofs).toBeNull();
    expect(console.error).toHaveBeenCalledTimes(8);
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("secret detail");
  });

  it("one failure does not cancel the other steps", async () => {
    const res = await call({
      leads: async () => {
        throw new Error("no leads table");
      },
    });
    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toEqual({
      purged: 1,
      purgedLeads: null,
      purgedOutbox: 4,
      expiredVerifications: 3,
      purgedDataRequests: 5,
      gate: { deleted: 6, salts: 7, overdue: 0, remaining: 8 },
      mailCounts: 9,
      speedCounts: 10,
      requestProofs: 11,
      failed: ["leads"],
    });
  });
});
