import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// WEB-075 slice 5: refusal paths of the staff completion route that data-request-complete-route.test.ts skips.
const SECRET = "route-edge-completion-secret-not-real";
const ID = "123e4567-e89b-12d3-a456-426614174000";
let queryImpl: () => Promise<unknown>;

async function post(raw: string, ip = "198.51.100.7") {
  vi.resetModules();
  vi.doMock("@/server/db", () => ({
    isDatabaseConfigured: () => true,
    getPool: () => ({ query: () => queryImpl() }),
  }));
  const { POST } = await import("@/app/api/data-request/complete/route");
  return POST(
    new Request("https://yulalab.com/api/data-request/complete", {
      method: "POST",
      headers: { authorization: `Bearer ${SECRET}`, "x-nf-client-connection-ip": ip },
      body: raw,
    }),
  );
}

describe("POST /api/data-request/complete edges", () => {
  beforeEach(() => {
    process.env.DATA_REQUEST_COMPLETION_SECRET = SECRET;
    process.env.DATA_REQUEST_COMPLETION_EXPIRES_AT = new Date(Date.now() + 60_000).toISOString();
    queryImpl = async () => ({ rowCount: 1, rows: [{ id: ID }] });
  });
  afterEach(() => {
    delete process.env.DATA_REQUEST_COMPLETION_SECRET;
    delete process.env.DATA_REQUEST_COMPLETION_EXPIRES_AT;
    vi.doUnmock("@/server/db");
    vi.restoreAllMocks();
  });

  it("rejects JSON that is not an object", async () => {
    for (const raw of ["[1,2]", "null", '"text"', "7"]) {
      const res = await post(raw);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "malformed_json" });
    }
  });

  it("answers 413 for a body over the 512-byte cap", async () => {
    const res = await post(JSON.stringify({ requestId: ID, assignedTo: "x".repeat(600) }));
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: "too_large" });
  });

  it("answers 503 without leaking the driver message when storage throws", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    queryImpl = async () => { throw new Error("row 123e4567 has secret value"); };
    const res = await post(JSON.stringify({ requestId: ID, assignedTo: "staff-1", product: null }));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "temporarily_unavailable" });
    expect(JSON.stringify(log.mock.calls)).not.toContain("secret value");
  });
});
