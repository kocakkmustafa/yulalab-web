import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const query = vi.fn();
vi.mock("@/server/db", () => ({
  getPool: vi.fn(() => ({ query })),
  isDatabaseConfigured: vi.fn(() => true),
}));

const HEALTH = "health-secret-for-tests";
const CRON = "cron-secret-for-tests";
const SHA = "a".repeat(40);

function req(url: string, auth?: string) {
  return new Request(`https://yulalab.com${url}`, auth ? { headers: { authorization: auth } } : {});
}
async function deep(auth?: string) {
  const { GET } = await import("@/app/api/health/deep/route");
  return GET(req("/api/health/deep", auth));
}

beforeEach(() => {
  query.mockReset();
  query.mockResolvedValue({ rows: [{ "?column?": 1 }] });
  delete process.env.YULA_HEALTH_SECRET;
  delete process.env.CRON_SECRET;
  delete process.env.YULA_BUILD_SHA;
});
afterEach(() => {
  delete process.env.YULA_HEALTH_SECRET;
  delete process.env.CRON_SECRET;
  delete process.env.YULA_BUILD_SHA;
});

describe("GET /api/health", () => {
  it("returns 200 with a SHA-shaped value, no-store, and touches no database", async () => {
    process.env.YULA_BUILD_SHA = SHA;
    const { GET } = await import("@/app/api/health/route");
    const res = GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(query).not.toHaveBeenCalled();
  });
  it("returns sha null when no build SHA exists", async () => {
    const { GET } = await import("@/app/api/health/route");
    expect(await GET().json()).toEqual({ ok: true, sha: null });
  });
});

describe("GET /api/health/deep", () => {
  it("is closed (503) when the secret is unset", async () => {
    const res = await deep(`Bearer ${HEALTH}`);
    expect(res.status).toBe(503);
    expect(JSON.stringify(await res.json())).not.toContain(HEALTH);
    expect(query).not.toHaveBeenCalled();
  });
  it("401 without a secret and with a wrong secret", async () => {
    process.env.YULA_HEALTH_SECRET = HEALTH;
    expect((await deep()).status).toBe(401);
    expect((await deep("Bearer nope")).status).toBe(401);
    expect(query).not.toHaveBeenCalled();
  });
  it("401 with the cron secret value", async () => {
    process.env.YULA_HEALTH_SECRET = HEALTH;
    process.env.CRON_SECRET = CRON;
    expect((await deep(`Bearer ${CRON}`)).status).toBe(401);
  });
  it("200 with the right secret and a working pool", async () => {
    process.env.YULA_HEALTH_SECRET = HEALTH;
    const res = await deep(`Bearer ${HEALTH}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, status: "ok" });
    expect(query).toHaveBeenCalledWith("SELECT 1");
  });
  it("503 db_unavailable on pool failure, without leaking the error", async () => {
    process.env.YULA_HEALTH_SECRET = HEALTH;
    query.mockRejectedValue(new Error("connect ECONNREFUSED postgres://u:p@host/db"));
    const res = await deep(`Bearer ${HEALTH}`);
    expect(res.status).toBe(503);
    const text = JSON.stringify(await res.json());
    expect(text).toContain("db_unavailable");
    expect(text).not.toContain("postgres");
  });
  it("source never mentions the purge role or the cron secret", () => {
    const src = readFileSync(path.resolve(import.meta.dirname, "../src/app/api/health/deep/route.ts"), "utf8");
    expect(src).not.toMatch(/purge/i);
    expect(src).not.toContain("CRON_SECRET");
    expect(src).toContain('getPool("intake")');
  });
});

describe("secret separation", () => {
  it("the health secret is refused by /api/purge as a Bearer (401)", async () => {
    process.env.YULA_HEALTH_SECRET = HEALTH;
    process.env.CRON_SECRET = CRON;
    const { GET } = await import("@/app/api/purge/route");
    const res = await GET(req("/api/purge", `Bearer ${HEALTH}`));
    expect(res.status).toBe(401);
  });
});

describe("GET /version.json", () => {
  it("is force-static and reports sha and builtAt", async () => {
    process.env.YULA_BUILD_SHA = SHA;
    const mod = await import("@/app/version.json/route");
    expect(mod.dynamic).toBe("force-static");
    const body = await mod.GET().json();
    expect(body.sha).toBe(SHA);
    expect(Number.isNaN(Date.parse(body.builtAt))).toBe(false);
  });
  it("sha is null without a build SHA", async () => {
    const mod = await import("@/app/version.json/route");
    expect((await mod.GET().json()).sha).toBeNull();
  });
  it("middleware matcher leaves /version.json and /api/health alone", async () => {
    const src = readFileSync(path.resolve(import.meta.dirname, "../src/middleware.ts"), "utf8");
    const literal = /matcher:\s*\["((?:[^"\\]|\\.)*)"\]/.exec(src)?.[1] ?? "";
    expect(literal).not.toBe("");
    const re = new RegExp(`^${JSON.parse(`"${literal}"`)}$`);
    expect(re.test("/version.json")).toBe(false);
    expect(re.test("/api/health")).toBe(false);
    expect(re.test("/api/health/deep")).toBe(false);
    expect(re.test("/en")).toBe(true);
  });
});
