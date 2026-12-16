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

  // Status codes, bodies, log lines, the 400/429 paths and signature freshness are
  // covered in tests/altcha.test.ts (GET /api/challenge block). Only what that file
  // does not pin down is kept here.
  it("marks the flag-off 503 uncacheable", async () => {
    vi.stubEnv("ALTCHA_ENABLED", "0");
    const res = await GET(request());
    expect(res.status).toBe(503);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("marks the unknown-purpose 400 uncacheable", async () => {
    for (const query of ["", "?purpose=admin", "?purpose="]) {
      const res = await GET(request(query));
      expect(res.status, query).toBe(400);
      expect(res.headers.get("cache-control")).toBe("no-store");
    }
  });

  it("signs the challenge with PBKDF2/SHA-256 and marks it uncacheable for every purpose", async () => {
    for (const purpose of ["lead", "data_request"]) {
      const res = await GET(request(`?purpose=${purpose}`));
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("no-store");
      const body = (await res.json()) as { parameters: Record<string, unknown> };
      expect(body.parameters.algorithm).toBe("PBKDF2/SHA-256");
    }
  });

  it("shares one bucket for callers without a usable address", async () => {
    for (let i = 0; i < 30; i += 1) await GET(request("?purpose=lead"));
    expect((await GET(request("?purpose=lead"))).status).toBe(429);
  });
});
