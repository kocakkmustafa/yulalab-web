import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import { claimOnce, OnceClaimUnavailableError } from "@/server/once-claim";
import { consumeRequestGate, GATE_RULES, RequestGateUnavailableError } from "@/server/request-gate";
import { allowRequest, resetRateLimit } from "@/server/rate-limit";
import { ORIGIN, SECRET_EMAIL, dsrBody, leadBody, loggedText, send } from "./helpers/forms-requests";

/**
 * YL-072: abuse checks of the public intake that no other suite covers. No
 * database: every case here must be decided before one is needed. The
 * database half is intake-abuse-db.test.ts, the forms are in
 * intake-abuse-forms.test.tsx, the full list in docs/operations/intake-abuse-checks.md.
 */
const KEYS = ["LEADS_ENABLED", "NEXT_PUBLIC_SITE_URL", "ALTCHA_ENABLED", "ALTCHA_HMAC_KEY"] as const;
let spies: Array<ReturnType<typeof vi.spyOn>>;

beforeEach(() => {
  for (const key of KEYS) delete process.env[key];
  process.env.LEADS_ENABLED = "1";
  spies = (["error", "warn", "log", "info"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
  resetRateLimit();
});
afterEach(() => {
  for (const key of KEYS) delete process.env[key];
  vi.restoreAllMocks();
});

const event = () => ({
  v: 1, event: "home_view", locale: "en", page: "/en", session: "0123456789abcdef0123456789abcdef",
});

/** One cheap request per route that reaches its limiter and needs no database. */
const ROUTES: Record<string, (headers: Record<string, string>) => Promise<Response>> = {
  leads: (headers) => send("leads", leadBody({ website: "x" }), headers),
  "data-request": (headers) => send("dsr", dsrBody({ requestType: "bogus" }), headers),
  challenge: async (headers) => {
    process.env.ALTCHA_ENABLED = "1";
    process.env.ALTCHA_HMAC_KEY = "test-only-altcha-key-ABUSE-0123456789abcdef-0123456789";
    const { GET } = await import("@/app/api/challenge/route");
    return GET(new Request(`${ORIGIN}/api/challenge?purpose=lead`, { headers }));
  },
  events: async (headers) => {
    const { POST } = await import("@/app/api/events/route");
    return POST(new Request(`${ORIGIN}/api/events`, {
      method: "POST", headers: { origin: ORIGIN, ...headers }, body: JSON.stringify(event()),
    }));
  },
};

describe.each(Object.keys(ROUTES))("%s: the per-instance limiter", (name) => {
  it("counts one IPv6 subscriber (/64) as one client, however often the address changes", async () => {
    const statuses: number[] = [];
    for (let i = 1; i <= 31; i += 1) {
      statuses.push((await ROUTES[name]({ "x-forwarded-for": `2001:db8:1:2::${i.toString(16)}` })).status);
    }
    expect(statuses.slice(0, 30)).not.toContain(429);
    expect(statuses[30]).toBe(429);
    // The neighbour in another /64 is not punished for it.
    expect((await ROUTES[name]({ "x-forwarded-for": "2001:db8:1:3::1" })).status).not.toBe(429);
  });
});

it("the limiter keeps no readable address in its keys", () => {
  const set = vi.spyOn(Map.prototype, "set");
  allowRequest("lead:203.0.113.77");
  const keys = set.mock.calls.map(([key]) => String(key));
  set.mockRestore();
  expect(keys.length).toBeGreaterThan(0);
  expect(keys.join("\n")).not.toContain("203.0.113.77");
});

describe("a hostile e-mail value", () => {
  it("costs no noticeable CPU: length is checked before the pattern", async () => {
    // Quadratic for the pattern (about 250 ms at this size) and it is judged
    // BEFORE the limiter, so nothing else would slow a caller down.
    const email = `a@${".".repeat(15_500)}@`;
    const test = vi.spyOn(RegExp.prototype, "test");
    const res = await send("leads", leadBody({ email }));
    const judged = test.mock.calls.some(([value]) => value === email);
    test.mockRestore();
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "email" });
    expect(judged).toBe(false);
  });
});

describe.each(["leads", "dsr"] as const)("%s: a body of the wrong type", (surface) => {
  it.each([
    ["a plain HTML form post", "application/x-www-form-urlencoded", `email=${encodeURIComponent(SECRET_EMAIL)}&consent=on`],
    ["a multipart post", "multipart/form-data; boundary=x", `--x\r\nContent-Disposition: form-data; name="email"\r\n\r\n${SECRET_EMAIL}\r\n--x--`],
    ["XML", "application/xml", `<email>${SECRET_EMAIL}</email>`],
    ["an empty body", "application/json", ""],
  ])("%s is a fixed 400 that repeats and logs nothing", async (_label, type, raw) => {
    const res = await send(surface, raw, { "content-type": type });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "malformed_json" });
    expect(loggedText(...(spies as never[]))).not.toContain(SECRET_EMAIL);
  });

  it("JSON sent as text/plain (a cross-site form can do that) is stopped by the origin check", async () => {
    const body = surface === "leads" ? leadBody() : dsrBody();
    const res = await send(surface, body, { "content-type": "text/plain", origin: "https://evil.example" });
    expect(res.status).toBe(403);
  });
});

describe("a clock that cannot be read", () => {
  const broken = new Date(Number.NaN);
  const db = () => ({ connect: vi.fn() }) as unknown as Pool & { connect: ReturnType<typeof vi.fn> };

  it("the quota counter refuses instead of allowing, before any connection", async () => {
    const pool = db();
    await expect(consumeRequestGate(pool, "203.0.113.1", [GATE_RULES.leadIpHour], { now: broken }))
      .rejects.toBeInstanceOf(RequestGateUnavailableError);
    expect(pool.connect).not.toHaveBeenCalled();
  });

  it("the use-once ledger refuses instead of accepting", async () => {
    const pool = db();
    await expect(claimOnce(pool, "altcha_used", "a".repeat(64), 60, { now: broken }))
      .rejects.toBeInstanceOf(OnceClaimUnavailableError);
    expect(pool.connect).not.toHaveBeenCalled();
  });

  it("a genuine proof is 'unavailable' (503), never accepted", async () => {
    const { createAltchaChallenge, verifyAltchaPayload } = await import("@/server/altcha");
    const { encodePayload, solveChallenge } = await import("@/lib/forms/altcha-client");
    const env = { ALTCHA_ENABLED: "1", ALTCHA_HMAC_KEY: "test-only-altcha-key-CLOCK-0123456789abcdef-0123456789" };
    const challenge = (await createAltchaChallenge("lead", { env })) as never;
    const payload = encodePayload(challenge, await solveChallenge(challenge));
    const pool = db();
    expect(await verifyAltchaPayload(payload, "lead", pool, { env, now: broken }))
      .toEqual({ ok: false, reason: "unavailable" });
    expect(pool.connect).not.toHaveBeenCalled();
  }, 30_000);
});
