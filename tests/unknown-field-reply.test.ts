import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseEventPayload } from "@/lib/analytics/events";

// WEB-136 (DNT-GUV-11): the 400 reply to an unknown field carries a fixed
// string, never the attacker-chosen field name. No database: every route
// rejects before it reaches storage, and the db module is mocked to throw so
// any storage access would fail the test loudly.
vi.mock("@/server/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/db")>()),
  getPool: () => {
    throw new Error("database must not be touched by an unknown-field rejection");
  },
  isDatabaseConfigured: () => false,
}));

const ORIGIN = "https://yulalab.com";
const HOSTILE_FIELD = "evil<script>alert(1)</script>_FIELDNAME";
// Visibly made up, in the shape of a browser session token (32 hex characters).
const SESSION = "deadbeef".repeat(4);

function request(path: string, payload: unknown): Request {
  return new Request(`${ORIGIN}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, cookie: "yula_count_visits=yes" },
    body: JSON.stringify(payload),
  });
}

function loggedText(): string {
  return JSON.stringify([
    ...vi.mocked(console.error).mock.calls,
    ...vi.mocked(console.warn).mock.calls,
    ...vi.mocked(console.log).mock.calls,
  ]);
}

beforeEach(() => {
  // The test process only: the repository and CI defaults are untouched.
  process.env.LEADS_ENABLED = "1";
  process.env.NEXT_PUBLIC_ATTRIBUTION_ENABLED = "1";
  process.env.NEXT_PUBLIC_SITE_URL = ORIGIN;
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.LEADS_ENABLED;
  delete process.env.NEXT_PUBLIC_ATTRIBUTION_ENABLED;
  delete process.env.NEXT_PUBLIC_SITE_URL;
});

describe("unknown field replies never echo the field name", () => {
  it("/api/leads answers 400 unknown_field", async () => {
    const { POST } = await import("@/app/api/leads/route");
    const res = await POST(request("/api/leads", { name: "A", email: "a@b.co", [HOSTILE_FIELD]: true }));
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: "unknown_field" });
    expect(text).not.toContain("FIELDNAME");
    expect(text).not.toContain("script");
    expect(loggedText()).not.toContain("FIELDNAME");
  });

  it("/api/data-request answers 400 unknown_field", async () => {
    const { POST } = await import("@/app/api/data-request/route");
    const res = await POST(request("/api/data-request", { email: "a@b.co", requestType: "access", [HOSTILE_FIELD]: 1 }));
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: "unknown_field" });
    expect(text).not.toContain("FIELDNAME");
    expect(text).not.toContain("script");
    expect(loggedText()).not.toContain("FIELDNAME");
  });

  it("/api/events answers 400 with the fixed reason", async () => {
    const { POST } = await import("@/app/api/events/route");
    const { resetRateLimit } = await import("@/server/rate-limit");
    resetRateLimit();
    const event = { v: 1, event: "product_view", locale: "tr", page: "/projects/lifeos", product: "lifeos", session: SESSION };
    const res = await POST(request("/api/events", { ...event, [HOSTILE_FIELD]: "x" }));
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ stored: false, reason: "unknown field" });
    expect(text).not.toContain("FIELDNAME");
    expect(text).not.toContain("script");
    expect(loggedText()).not.toContain("FIELDNAME");
  });

  it("the event validator's reason is the fixed string, whatever the key", () => {
    const event = { v: 1, event: "product_view", locale: "tr", page: "/projects/lifeos", product: "lifeos", session: SESSION };
    for (const key of [HOSTILE_FIELD, "email", "__proto__x", "a".repeat(500)]) {
      const result = parseEventPayload({ ...event, [key]: "x" });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toBe("unknown field");
    }
  });
});
