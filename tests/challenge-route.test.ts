import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/challenge/route";
import { resetRateLimit } from "@/server/rate-limit";

// Not a secret: a throwaway string that exists only inside this test file.
const KEY = "test-only-challenge-route-key-0123456789abcdef";

function request(query = "?purpose=lead", headers: Record<string, string> = {}): Request {
  return new Request(`https://example.test/api/challenge${query}`, { headers });
}

describe("GET /api/challenge (WEB-075)", () => {
  beforeEach(() => {
    resetRateLimit();
    vi.stubEnv("ALTCHA_ENABLED", "1");
    vi.stubEnv("ALTCHA_HMAC_KEY", KEY);
    vi.stubEnv("ALTCHA_HMAC_KEY_PREVIOUS", "");
    // Client-address logic is provider-aware (platform.ts detectPlatform); a CI
    // or dev shell that sets one of these would change which header is trusted.
    vi.stubEnv("VERCEL", "");
    vi.stubEnv("YULA_PLATFORM", "");
    vi.stubEnv("NETLIFY", "");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    resetRateLimit();
  });

  it("is a plain 503 with no log line while the flag is off", async () => {
    vi.stubEnv("ALTCHA_ENABLED", "0");
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const res = await GET(request());
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "challenge_unavailable" });
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(log).not.toHaveBeenCalled();
  });

  it("is a loud 503 when the key is too short, without printing the key", async () => {
    vi.stubEnv("ALTCHA_HMAC_KEY", "short");
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const res = await GET(request());
    expect(res.status).toBe(503);
    // Exactly one call with exactly one argument: the fixed message, so the
    // configured key value cannot ride along as a second argument.
    expect(log.mock.calls).toEqual([
      ["altcha misconfigured: ALTCHA_ENABLED=1 but short_key; refusing requests (503)"],
    ]);
  });

  it("refuses an unknown or absent purpose with 400 and no-store", async () => {
    for (const query of ["", "?purpose=admin", "?purpose="]) {
      const res = await GET(request(query));
      expect(res.status, query).toBe(400);
      expect(await res.json()).toEqual({ error: "purpose" });
      expect(res.headers.get("cache-control")).toBe("no-store");
    }
  });

  it("returns a fresh signed challenge for each known purpose, never cacheable", async () => {
    for (const purpose of ["lead", "data_request"]) {
      const res = await GET(request(`?purpose=${purpose}`));
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("no-store");
      const body = (await res.json()) as { parameters: Record<string, unknown>; signature: string };
      expect(typeof body.signature).toBe("string");
      expect(body.parameters.algorithm).toBe("PBKDF2/SHA-256");
    }
    const a = (await (await GET(request())).json()) as { signature: string };
    const b = (await (await GET(request())).json()) as { signature: string };
    expect(a.signature).not.toBe(b.signature);
  });

  it("rate limits one address after 30 calls with a 429 that carries Retry-After", async () => {
    const headers = { "x-nf-client-connection-ip": "203.0.113.50" };
    for (let i = 0; i < 30; i += 1) {
      expect((await GET(request("?purpose=lead", headers))).status).toBe(200);
    }
    const limited = await GET(request("?purpose=lead", headers));
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("60");
    // Another address is unaffected.
    const other = await GET(request("?purpose=lead", { "x-nf-client-connection-ip": "203.0.113.51" }));
    expect(other.status).toBe(200);
  });

  it("shares one bucket for callers without a usable address", async () => {
    for (let i = 0; i < 30; i += 1) await GET(request("?purpose=lead"));
    expect((await GET(request("?purpose=lead"))).status).toBe(429);
  });
});
