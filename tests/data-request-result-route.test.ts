import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * YL-063: `result` on POST /api/data-request/complete: one word of a fixed list, or nothing. Storage is a fake pool; the
 * proof itself is tested against a real database in data-request-proof.test.ts.
 */
const SECRET = "route-test-completion-secret-not-real";
const ID = "123e4567-e89b-12d3-a456-426614174000";
let direct: unknown[][];
let inside: [string, unknown[] | undefined][];
let released: unknown[];
let failAt: RegExp | undefined;

async function post(more: Record<string, unknown>, auth = `Bearer ${SECRET}`) {
  vi.resetModules();
  const answer = { rowCount: 1, rows: [{ id: ID, found: true, answer: "completed" }] };
  vi.doMock("@/server/db", () => ({
    isDatabaseConfigured: () => true,
    getPool: () => ({
      query: async (...args: unknown[]) => { direct.push(args); return answer; },
      connect: async () => ({
        query: async (text: string, values?: unknown[]) => {
          inside.push([text, values]);
          if (failAt?.test(text)) throw new Error("secret detail");
          return answer;
        },
        release: (broken: unknown) => released.push(broken),
      }),
    }),
  }));
  const { POST } = await import("@/app/api/data-request/complete/route");
  return POST(new Request("https://yulalab.com/api/data-request/complete", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: auth },
    body: JSON.stringify({ requestId: ID, assignedTo: "staff-1", product: null, ...more }),
  }));
}

describe("the result of a data request", () => {
  beforeEach(() => {
    [direct, inside, released, failAt] = [[], [], [], undefined];
    process.env.DATA_REQUEST_COMPLETION_SECRET = SECRET;
    process.env.DATA_REQUEST_COMPLETION_EXPIRES_AT = new Date(Date.now() + 60_000).toISOString();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    delete process.env.DATA_REQUEST_COMPLETION_SECRET;
    delete process.env.DATA_REQUEST_COMPLETION_EXPIRES_AT;
    vi.doUnmock("@/server/db");
    vi.restoreAllMocks();
  });

  it("each word of the list travels in the transaction that closes the request", async () => {
    for (const result of ["fulfilled", "partly_fulfilled", "nothing_held", "refused"]) {
      inside = [];
      const res = await post({ result });
      expect([res.status, await res.json()]).toEqual([200, { completed: true, proof: true }]);
      expect(inside[0][0]).toBe("BEGIN");
      expect(inside[1]).toEqual([expect.stringContaining("set_config('yulalab.request_result', $1, true)"), [result]]);
      expect(inside.at(-1)![0]).toBe("COMMIT");
    }
    expect([direct, released]).toEqual([[], [false, false, false, false]]);
  });

  it("anything else is refused before the storage is touched, also the word for a missing result and free text", async () => {
    for (const result of ["not_stated", "Fulfilled", "", "Ada asked by phone", null, 1, true, ["refused"], {}]) {
      const res = await post({ result });
      expect([res.status, await res.json()], JSON.stringify(result)).toEqual([400, { error: "invalid_input" }]);
    }
    expect((await post({ note: "Ada" })).status).toBe(400);
    expect([direct, inside]).toEqual([[], []]);
  });

  it("without it the call is the one of before; a wrong credential takes no connection", async () => {
    const res = await post({});
    expect([res.status, await res.json(), direct.length, inside.length]).toEqual([200, { completed: true }, 1, 0]);
    expect((await post({ result: "fulfilled" }, "Bearer wrong")).status).toBe(401);
    expect([inside, released]).toEqual([[], []]);
  });

  it("a storage failure answers 503 without a detail and never reuses the connection", async () => {
    for (const at of [/^BEGIN/, /UPDATE data_requests|complete_data_request/, /^COMMIT/]) {
      [failAt, released] = [at, []];
      const res = await post({ result: "refused" });
      expect([res.status, await res.json(), released], String(at)).toEqual([503, { error: "temporarily_unavailable" }, [true]]);
    }
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("secret detail");
  });
});
