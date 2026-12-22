import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// WEB-206: the staff path that calls completeDataRequest. Storage is a fake pool (the SQL itself is covered
// against a real database in data-request-lifecycle.test.ts); what is asserted here is who gets through.

const SECRET = "route-test-completion-secret-not-real";
const ID = "123e4567-e89b-12d3-a456-426614174000";
let queries: unknown[][];
let configured: boolean;

async function post(body: unknown, auth?: string) {
  vi.resetModules();
  vi.doMock("@/server/db", () => ({
    isDatabaseConfigured: () => configured,
    getPool: () => ({
      query: async (...args: unknown[]) => {
        queries.push(args);
        return { rowCount: 1, rows: [{ answer: "completed" }] };
      },
    }),
  }));
  const { POST } = await import("@/app/api/data-request/complete/route");
  return POST(
    new Request("https://yulalab.com/api/data-request/complete", {
      method: "POST",
      headers: { "content-type": "application/json", ...(auth === undefined ? {} : { authorization: auth }) },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
}

describe("POST /api/data-request/complete", () => {
  beforeEach(() => {
    queries = [];
    configured = true;
    process.env.DATA_REQUEST_COMPLETION_SECRET = SECRET;
    process.env.DATA_REQUEST_COMPLETION_EXPIRES_AT = new Date(Date.now() + 60_000).toISOString();
  });
  afterEach(() => {
    delete process.env.DATA_REQUEST_COMPLETION_SECRET;
    delete process.env.DATA_REQUEST_COMPLETION_EXPIRES_AT;
    vi.doUnmock("@/server/db");
  });

  it("completes with the right bearer secret and writes through the intake pool", async () => {
    const res = await post({ requestId: ID, assignedTo: "staff-1", product: null }, `Bearer ${SECRET}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ completed: true });
    expect(queries).toHaveLength(1);
    // The function of 0023 gets a proof, not the secret (data-request-functions.test.ts).
    expect(queries[0][1]).toEqual([ID, "staff-1", null, expect.stringMatching(/^[0-9a-f]{64}$/)]);
    expect(JSON.stringify(queries)).not.toContain(SECRET);
  });

  it("answers 401 and writes nothing for a missing, wrong or unconfigured secret", async () => {
    for (const auth of [undefined, "Bearer wrong", `Basic ${SECRET}`, "Bearer "]) {
      const res = await post({ requestId: ID, assignedTo: "staff-1", product: null }, auth);
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: "unauthorized" });
    }
    delete process.env.DATA_REQUEST_COMPLETION_SECRET;
    expect((await post({ requestId: ID, assignedTo: "staff-1", product: null }, "Bearer ")).status).toBe(401);
    expect(queries).toHaveLength(0);
  });

  it("never reads the secret from the body", async () => {
    const res = await post({ requestId: ID, assignedTo: "staff-1", product: null, credential: SECRET });
    expect(res.status).toBe(400);
    expect(queries).toHaveLength(0);
  });

  it("refuses malformed input with 400 and an owner id that looks like an address", async () => {
    expect((await post("{nope", `Bearer ${SECRET}`)).status).toBe(400);
    expect((await post({ requestId: 5, assignedTo: "staff-1", product: null }, `Bearer ${SECRET}`)).status).toBe(400);
    expect((await post({ requestId: "not-an-id", assignedTo: "staff-1", product: null }, `Bearer ${SECRET}`)).status).toBe(400);
    expect((await post({ requestId: ID, assignedTo: "a@b.co", product: null }, `Bearer ${SECRET}`)).status).toBe(400);
    expect(queries).toHaveLength(0);
  });

  it("requires the product: a missing, unknown or non-text one is 400 and nothing is written", async () => {
    for (const product of [undefined, "", "LifeOS", "ostinato", 1, ["lifeos"]]) {
      const res = await post({ requestId: ID, assignedTo: "staff-1", product }, `Bearer ${SECRET}`);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_input" });
    }
    expect(queries).toHaveLength(0);
  });

  it("answers 503 when storage is not configured", async () => {
    configured = false;
    expect((await post({ requestId: ID, assignedTo: "staff-1", product: null }, `Bearer ${SECRET}`)).status).toBe(503);
  });
});
