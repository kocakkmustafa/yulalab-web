import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// WEB-061 d1: the optional `product` field of POST /api/data-request.
// No database: storage, mail configuration and the write itself are mocked, so
// this file runs locally and in CI alike (the stored-column checks that need a
// real database are in data-request-route.test.ts).
const state = vi.hoisted(() => ({
  configured: false,
  created: [] as unknown[],
}));

vi.mock("@/server/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/db")>()),
  getPool: () => ({}),
  isDatabaseConfigured: () => state.configured,
}));
vi.mock("@/server/mail", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/mail")>()),
  dataRequestDeliveryMissingConfig: () => [],
}));
vi.mock("@/server/data-requests", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/data-requests")>()),
  createDataRequest: async (_pool: unknown, input: unknown) => {
    state.created.push(input);
    return { token: "never-returned" };
  },
}));

const ORIGIN = "https://yulalab.com";
const HOSTILE = "evil<script>alert(1)</script>_PRODUCTNAME";
const NOT_ACCEPTING = { error: "not_accepting_submissions", contact: "support@yulalab.com" };
const UNAVAILABLE = { error: "temporarily_unavailable", contact: "support@yulalab.com" };

async function post(payload: unknown): Promise<Response> {
  const { POST } = await import("@/app/api/data-request/route");
  return POST(
    new Request(`${ORIGIN}/api/data-request`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify(payload),
    }),
  );
}

function loggedText(): string {
  return JSON.stringify([
    ...vi.mocked(console.error).mock.calls,
    ...vi.mocked(console.warn).mock.calls,
    ...vi.mocked(console.log).mock.calls,
  ]);
}

beforeEach(async () => {
  state.configured = false;
  state.created = [];
  process.env.NEXT_PUBLIC_SITE_URL = ORIGIN;
  delete process.env.LEADS_ENABLED;
  delete process.env.ALTCHA_ENABLED;
  delete process.env.REQUEST_GATE_ENABLED;
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  const { resetRateLimit } = await import("@/server/rate-limit");
  resetRateLimit();
});

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.LEADS_ENABLED;
  delete process.env.NEXT_PUBLIC_SITE_URL;
});

describe("collection closed (LEADS_ENABLED not 1): the 503 is unchanged by `product`", () => {
  const base = { email: "a@b.co", requestType: "delete" };

  it.each([
    ["no product", base],
    ["a valid product", { ...base, product: "lifeos" }],
    ["the other valid product", { ...base, product: "motion" }],
    ["an invalid product (closed is answered before shape)", { ...base, product: HOSTILE }],
  ])("answers 503 not_accepting_submissions with %s and stores nothing", async (_label, payload) => {
    const res = await post(payload);
    expect(res.status).toBe(503);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual(NOT_ACCEPTING);
    expect(text).not.toContain("PRODUCTNAME");
    expect(state.created).toEqual([]);
  });
});

describe("collection open: the allowlist", () => {
  beforeEach(() => {
    process.env.LEADS_ENABLED = "1";
  });

  it.each([
    ["an unknown name", "other"],
    ["a name that differs only in case", "LIFEOS"],
    ["an empty string", ""],
    ["a padded name", " lifeos"],
    ["a product that is not on the list", "braavolabs"],
    ["a number", 1],
    ["null", null],
    ["an object", { name: "lifeos" }],
    ["an array", ["lifeos"]],
    ["a hostile string", HOSTILE],
  ])("answers 400 with the fixed code for %s and never echoes the value", async (_label, product) => {
    state.configured = true;
    const res = await post({ email: "a@b.co", requestType: "delete", product });
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: "product" });
    expect(text).not.toContain("PRODUCTNAME");
    expect(text).not.toContain("script");
    expect(loggedText()).not.toContain("PRODUCTNAME");
    expect(state.created).toEqual([]);
  });

  it("still rejects an unknown field with unknown_field (the allowlist only gained `product`)", async () => {
    const res = await post({ email: "a@b.co", requestType: "delete", [HOSTILE]: 1 });
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: "unknown_field" });
  });

  it("a valid product passes shape validation: with storage unconfigured the answer is the generic 503, not 400", async () => {
    for (const product of ["lifeos", "motion"]) {
      const res = await post({ email: "a@b.co", requestType: "delete", product });
      expect(res.status, product).toBe(503);
      await expect(res.json()).resolves.toEqual(UNAVAILABLE);
    }
  });

  it("is backward compatible: no product means the same answer as before (202) and no product in the stored input", async () => {
    state.configured = true;
    const res = await post({ email: "a@b.co", requestType: "delete" });
    expect(res.status).toBe(202);
    await expect(res.json()).resolves.toEqual({ status: "submitted" });
    expect(state.created).toEqual([{ email: "a@b.co", requestType: "delete", locale: "tr" }]);
    expect(Object.keys(state.created[0] as object)).not.toContain("product");
  });

  // The product is accepted for the deletion type only (this was "access" before the
  // tightening; the stored-input and 202 expectations are unchanged).
  it.each(["lifeos", "motion"])("hands a valid product (%s) to storage, with the same 202 body", async (product) => {
    state.configured = true;
    const res = await post({ email: "a@b.co", requestType: "delete", locale: "en", product });
    expect(res.status).toBe(202);
    await expect(res.json()).resolves.toEqual({ status: "submitted" });
    expect(state.created).toEqual([{ email: "a@b.co", requestType: "delete", locale: "en", product }]);
  });

  it("accepts a valid product with a deletion request (lifeos): 202 and the product reaches storage", async () => {
    state.configured = true;
    const res = await post({ email: "a@b.co", requestType: "delete", product: "lifeos" });
    expect(res.status).toBe(202);
    await expect(res.json()).resolves.toEqual({ status: "submitted" });
    expect(state.created).toEqual([{ email: "a@b.co", requestType: "delete", locale: "tr", product: "lifeos" }]);
  });

  it.each(["access", "correct"])(
    "refuses a product with a %s request: 400 with the fixed code, never echoes it, stores nothing",
    async (requestType) => {
      state.configured = true;
      for (const product of ["lifeos", "motion", HOSTILE]) {
        const res = await post({ email: "a@b.co", requestType, product });
        expect(res.status, `${requestType}/${String(product).slice(0, 8)}`).toBe(400);
        const text = await res.text();
        expect(JSON.parse(text)).toEqual({ error: "product" });
        expect(text).not.toContain("PRODUCTNAME");
        expect(loggedText()).not.toContain("PRODUCTNAME");
      }
      expect(state.created).toEqual([]);
    },
  );

  it("a 400 for product-with-another-type does not depend on storage being configured", async () => {
    state.configured = false;
    const res = await post({ email: "a@b.co", requestType: "access", product: "lifeos" });
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: "product" });
  });

  it("a 400 for `product` does not depend on storage being configured", async () => {
    state.configured = false;
    const res = await post({ email: "a@b.co", requestType: "delete", product: "nope" });
    expect(res.status).toBe(400);
  });
});
