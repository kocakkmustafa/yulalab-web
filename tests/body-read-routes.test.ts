import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Body-read failures answer before any storage is touched, so no database is needed.
// The pool is a hand-written fake (same pattern as forms-negative.test.ts): the
// tests assert that the write path (getPool / connect / query) is never entered.
const state = vi.hoisted(() => ({
  getPool: vi.fn(),
  pool: { connect: vi.fn(), query: vi.fn() },
}));

vi.mock("@/server/db", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/server/db")>();
  return {
    ...original,
    getPool: (role: "intake" | "mail" | "purge") => {
      state.getPool(role);
      // Every route under test reads and writes through the intake role only.
      if (role !== "intake") throw new Error(`unexpected pool role: ${role}`);
      return state.pool;
    },
  };
});

function expectNothingWritten() {
  expect(state.getPool).not.toHaveBeenCalled();
  expect(state.pool.connect).not.toHaveBeenCalled();
  expect(state.pool.query).not.toHaveBeenCalled();
}

const ORIGIN = "https://yulalab.com";
const enc = new TextEncoder();

function req(url: string, stream: ReadableStream<Uint8Array>, headers: Record<string, string> = {}) {
  return new Request(`${ORIGIN}${url}`, {
    method: "POST",
    headers: { origin: ORIGIN, cookie: "yula_count_visits=yes", "content-type": "application/json", ...headers },
    body: stream,
    // @ts-expect-error duplex is required by undici for stream bodies
    duplex: "half",
  });
}
const stalled = () =>
  new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(enc.encode('{"na'));
    },
  });
const erroring = () => {
  let sent = false;
  return new ReadableStream<Uint8Array>({
    pull(c) {
      if (!sent) {
        sent = true;
        c.enqueue(enc.encode("{"));
        return;
      }
      c.error(new Error("personal@example.com"));
    },
  });
};

const routes = [
  ["leads", "/api/leads", () => import("@/app/api/leads/route")],
  ["data-request", "/api/data-request", () => import("@/app/api/data-request/route")],
  ["events", "/api/events", () => import("@/app/api/events/route")],
] as const;

beforeEach(() => {
  state.getPool.mockClear();
  state.pool.connect.mockClear();
  state.pool.query.mockClear();
  process.env.LEADS_ENABLED = "1";
  process.env.NEXT_PUBLIC_ATTRIBUTION_ENABLED = "1";
  process.env.NEXT_PUBLIC_SITE_URL = ORIGIN;
});
afterEach(() => {
  delete process.env.LEADS_ENABLED;
  delete process.env.NEXT_PUBLIC_ATTRIBUTION_ENABLED;
  vi.useRealTimers();
});

describe.each(routes)("%s: body read failures", (_name, url, load) => {
  it("stalled body: fixed 408, nothing written", async () => {
    vi.useFakeTimers();
    const { POST } = await load();
    const pending = POST(req(url, stalled()));
    await vi.advanceTimersByTimeAsync(6_000);
    const res = await pending;
    expect(res.status).toBe(408);
    expect(await res.text()).not.toContain("na");
    expectNothingWritten();
  });

  it("mid-body stream error: fixed 400, no error text", async () => {
    const { POST } = await load();
    const res = await POST(req(url, erroring()));
    expect(res.status).toBe(400);
    expect(await res.text()).not.toContain("personal@");
    expectNothingWritten();
  });
});

describe("leads: Content-Length pre-check", () => {
  it("declared 999999 bytes is refused with 413 before reading", async () => {
    const { POST } = await import("@/app/api/leads/route");
    const body = new ReadableStream<Uint8Array>({
      pull() {
        throw new Error("body must not be read");
      },
    });
    const res = await POST(req("/api/leads", body, { "content-length": "999999" }));
    expect(res.status).toBe(413);
  });
});

describe("fake getPool", () => {
  it("serves the intake role and rejects any other role", async () => {
    const { getPool } = await import("@/server/db");
    expect(getPool("intake")).toBe(state.pool);
    expect(state.getPool).toHaveBeenLastCalledWith("intake");
    expect(() => getPool("mail")).toThrow("unexpected pool role: mail");
    expect(() => getPool("purge")).toThrow("unexpected pool role: purge");
  });
});
