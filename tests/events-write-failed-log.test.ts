import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// WEB-074 (DNT-GUV-10): the events route logs a failed attribution write as
// error class + SQLSTATE only. The driver's `error.message` can carry object or
// constraint names, so it must never reach the log. No database: the write
// layer is mocked, same approach as events-route-schema-pending.test.ts.
const recordAttribution = vi.fn();
vi.mock("@/server/attribution", () => ({
  recordAttribution: (...args: unknown[]) => recordAttribution(...args),
}));
vi.mock("@/server/db", () => ({
  getPool: () => ({}),
  validateDatabaseRoleConfiguration: () => ({ ready: true }),
}));

const ORIGIN = "https://yulalab.com";
// Visibly made up, in the shape of a browser session token (32 hex characters).
const SESSION = "deadbeef".repeat(4);
const legacy = { v: 1, event: "product_view", locale: "tr", page: "/projects/lifeos", product: "lifeos", session: SESSION };

async function post(payload: unknown) {
  const { resetRateLimit } = await import("@/server/rate-limit");
  resetRateLimit();
  const { resetTally } = await import("@/server/tally");
  resetTally();
  const { POST } = await import("@/app/api/events/route");
  return POST(
    new Request(`${ORIGIN}/api/events`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN, cookie: "yula_count_visits=yes" },
      body: JSON.stringify(payload),
    }),
  );
}

function loggedErrors(): unknown[][] {
  return vi.mocked(console.error).mock.calls;
}

beforeEach(() => {
  recordAttribution.mockReset();
  process.env.ATTRIBUTION_SECRET = "test-secret-not-a-real-one";
  process.env.NEXT_PUBLIC_ATTRIBUTION_ENABLED = "1";
  process.env.NEXT_PUBLIC_SITE_URL = ORIGIN;
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.ATTRIBUTION_SECRET;
  delete process.env.NEXT_PUBLIC_ATTRIBUTION_ENABLED;
});

describe("attribution write failure log", () => {
  it("logs the error class and the SQLSTATE, never the driver message", async () => {
    recordAttribution.mockRejectedValue(
      Object.assign(new Error('duplicate key value violates unique constraint "attributions_pkey" (secret detail)'), {
        code: "23505",
      }),
    );
    const res = await post(legacy);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ stored: false, reason: "write_failed" });
    expect(loggedErrors()).toEqual([["attribution write failed", "Error", "23505"]]);
    expect(JSON.stringify(loggedErrors())).not.toContain("secret detail");
    expect(JSON.stringify(loggedErrors())).not.toContain("attributions_pkey");
  });

  it("logs no-code when the error carries no SQLSTATE", async () => {
    recordAttribution.mockRejectedValue(new Error("connect ECONNREFUSED 10.0.0.5:5432 (secret detail)"));
    await post(legacy);
    expect(loggedErrors()).toEqual([["attribution write failed", "Error", "no-code"]]);
    expect(JSON.stringify(loggedErrors())).not.toContain("10.0.0.5");
  });

  it("does not trust a code that is not a five-character SQLSTATE", async () => {
    recordAttribution.mockRejectedValue(
      Object.assign(new Error("boom"), { code: "ECONNREFUSED 10.0.0.5 (secret detail)" }),
    );
    await post(legacy);
    expect(loggedErrors()).toEqual([["attribution write failed", "Error", "no-code"]]);
  });

  it("logs unknown for a thrown non-Error and still answers 503", async () => {
    recordAttribution.mockRejectedValue("secret detail");
    const res = await post(legacy);
    expect(res.status).toBe(503);
    expect(loggedErrors()).toEqual([["attribution write failed", "unknown", "no-code"]]);
  });

  it("never logs the event payload", async () => {
    recordAttribution.mockRejectedValue(Object.assign(new Error("x"), { code: "57P01" }));
    await post(legacy);
    const text = JSON.stringify(loggedErrors());
    expect(text).not.toContain(SESSION);
    expect(text).not.toContain("/projects/lifeos");
  });
});
