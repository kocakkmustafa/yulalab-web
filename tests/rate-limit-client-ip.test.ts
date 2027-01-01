import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clientIp } from "@/server/rate-limit";

// Visibly made up, in the shape of a browser session token (32 hex characters).
const SESSION = "deadbeef".repeat(4);

const h = (init: Record<string, string>) => new Headers(init);
const CF = { YULA_PLATFORM: "cloudflare" };
const UNKNOWN = {};
const VERCEL = { VERCEL: "1" };

describe("clientIp", () => {
  it("on Cloudflare prefers cf-connecting-ip over a forged x-forwarded-for", () => {
    const headers = h({
      "cf-connecting-ip": "203.0.113.7",
      "x-forwarded-for": "1.1.1.1, 2.2.2.2",
      "x-real-ip": "3.3.3.3",
    });
    expect(clientIp(headers, CF)).toBe("203.0.113.7");
    // Rotating the forged header changes nothing.
    const rotated = h({
      "cf-connecting-ip": "203.0.113.7",
      "x-forwarded-for": "9.9.9.9",
    });
    expect(clientIp(rotated, CF)).toBe("203.0.113.7");
  });

  it("does not return a forged x-forwarded-for when cf-connecting-ip is invalid", () => {
    expect(
      clientIp(h({ "cf-connecting-ip": "garbage", "x-forwarded-for": "1.1.1.1" }), CF),
    ).toBeNull();
  });

  it("on Vercel uses the first x-forwarded-for hop and ignores the header of another host", () => {
    const headers = h({
      "x-forwarded-for": "198.51.100.9, 10.0.0.1",
      "cf-connecting-ip": "6.6.6.6",
    });
    expect(clientIp(headers, VERCEL)).toBe("198.51.100.9");
  });

  it("on an unknown host uses the first x-forwarded-for hop", () => {
    expect(clientIp(h({ "x-forwarded-for": "198.51.100.9, 10.0.0.1" }), UNKNOWN)).toBe("198.51.100.9");
  });

  it("falls back to x-real-ip and accepts IPv6", () => {
    expect(clientIp(h({ "x-real-ip": "2001:DB8::1" }), UNKNOWN)).toBe("2001:db8::1");
    expect(clientIp(h({ "x-real-ip": "192.0.2.5" }), VERCEL)).toBe("192.0.2.5");
  });

  it.each([
    ["empty", ""],
    ["not an ip", "evil"],
    ["with port", "1.2.3.4:80"],
    ["out-of-range octet", "999.1.1.1"],
    ["too long", "1".repeat(65)],
    ["too long ipv6", `${"0:".repeat(40)}1`],
  ])("rejects %s", (_l, value) => {
    expect(clientIp(h({ "cf-connecting-ip": value }), CF)).toBeNull();
    expect(clientIp(h({ "x-forwarded-for": value }), UNKNOWN)).toBeNull();
    expect(clientIp(h({ "x-forwarded-for": value }), VERCEL)).toBeNull();
  });

  it("returns null when no header exists", () => {
    expect(clientIp(h({}), CF)).toBeNull();
    expect(clientIp(h({}), UNKNOWN)).toBeNull();
    expect(clientIp(h({}), VERCEL)).toBeNull();
  });
});

describe("IPv6 canonicalisation", () => {
  it("maps equivalent spellings to one key", () => {
    const a = clientIp(h({ "x-real-ip": "2001:db8::1" }), UNKNOWN);
    const b = clientIp(h({ "x-real-ip": "2001:0DB8:0:0:0:0:0:1" }), UNKNOWN);
    expect(a).not.toBeNull();
    expect(a).toBe(b);
    expect(a).not.toContain("[");
  });

  it("rejects zone ids", () => {
    expect(clientIp(h({ "x-real-ip": "fe80::1%eth0" }), UNKNOWN)).toBeNull();
    expect(clientIp(h({ "x-real-ip": "fe80::1%25eth0" }), UNKNOWN)).toBeNull();
  });

  it("canonicalises IPv4-mapped IPv6 deterministically", () => {
    const a = clientIp(h({ "x-real-ip": "::ffff:1.2.3.4" }), UNKNOWN);
    const b = clientIp(h({ "x-real-ip": "::FFFF:0102:0304" }), UNKNOWN);
    expect(a).toBe("::ffff:102:304");
    expect(a).toBe(b);
  });
});

describe("routes key the limiter on clientIp", () => {
  const keys: string[] = [];
  const ORIGIN = "https://yulalab.com";

  beforeEach(() => {
    keys.length = 0;
    vi.resetModules();
    vi.stubEnv("VERCEL", "");
    vi.stubEnv("YULA_PLATFORM", "cloudflare");
    vi.stubEnv("LEADS_ENABLED", "1");
    vi.doMock("@/server/rate-limit", async (importOriginal) => ({
      ...(await importOriginal<typeof import("@/server/rate-limit")>()),
      allowRequest: (key: string) => {
        keys.push(key);
        return false;
      },
    }));
  });

  afterEach(() => {
    vi.doUnmock("@/server/rate-limit");
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  const headers = (extra: Record<string, string> = {}) => ({
    origin: ORIGIN,
    cookie: "yula_count_visits=yes",
    "content-type": "application/json",
    "cf-connecting-ip": "203.0.113.7",
    "x-forwarded-for": "6.6.6.6",
    ...extra,
  });

  beforeEach(() => vi.stubEnv("NEXT_PUBLIC_ATTRIBUTION_ENABLED", "1"));

  const eventBody = JSON.stringify({
    v: 1,
    event: "store_outbound",
    locale: "tr",
    page: "/projects/lifeos",
    product: "lifeos",
    target: "https://apps.apple.com/tr/app/id6771527233",
    targetCategory: "store",
    session: SESSION,
  });

  it("events: cf-connecting-ip wins over forged x-forwarded-for", async () => {
    const { POST } = await import("@/app/api/events/route");
    const res = await POST(
      new Request(`${ORIGIN}/api/events`, { method: "POST", headers: headers(), body: eventBody }),
    );
    expect(res.status).toBe(429);
    expect(keys).toEqual(["ip:203.0.113.7"]);
  });

  it("events: no valid IP means one shared bucket, never the session the caller chose", async () => {
    const { POST } = await import("@/app/api/events/route");
    await POST(
      new Request(`${ORIGIN}/api/events`, {
        method: "POST",
        headers: headers({ "cf-connecting-ip": "junk" }),
        body: eventBody,
      }),
    );
    expect(keys).toEqual(["event:unknown"]);
  });

  it("leads: lead:<ip> from cf-connecting-ip, lead:unknown without one", async () => {
    const { POST } = await import("@/app/api/leads/route");
    const payload = JSON.stringify({
      name: "Kaan",
      email: "someone@example.com",
      intent: "studio",
      message: "We would like to talk about a build.",
      locale: "tr",
      consent: true,
      website: "",
      budgetBand: "150-400k",
      timing: "now",
      decisionRole: "founder",
    });
    const send = (hdrs: Record<string, string>) =>
      POST(new Request(`${ORIGIN}/api/leads`, { method: "POST", headers: hdrs, body: payload }));
    expect((await send(headers())).status).toBe(429);
    await send({ origin: ORIGIN, "content-type": "application/json" });
    expect(keys).toEqual(["lead:203.0.113.7", "lead:unknown"]);
  });

  it("data-request: dsr:<ip> from cf-connecting-ip, dsr:unknown without one", async () => {
    const { POST } = await import("@/app/api/data-request/route");
    const send = (hdrs: Record<string, string>) =>
      POST(
        new Request(`${ORIGIN}/api/data-request`, {
          method: "POST",
          headers: hdrs,
          body: JSON.stringify({ token: "x" }),
        }),
      );
    expect((await send(headers())).status).toBe(429);
    await send({ origin: ORIGIN, "content-type": "application/json" });
    expect(keys).toEqual(["dsr:203.0.113.7", "dsr:unknown"]);
  });
});

describe("what another host's runtime or header says is not read", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("neither a runtime context nor x-nf-client-connection-ip gives an address, on any platform", () => {
    vi.stubGlobal("Netlify", { context: { ip: "203.0.113.7" } });
    for (const env of [CF, UNKNOWN, VERCEL, { NETLIFY: "true" }]) {
      expect(clientIp(h({ "x-nf-client-connection-ip": "203.0.113.8" }), env)).toBeNull();
    }
  });
});
