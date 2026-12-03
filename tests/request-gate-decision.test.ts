import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  consumeRequestGate,
  GATE_RULES,
  RequestGateUnavailableError,
  resetRequestGateCache,
  type GateRule,
} from "@/server/request-gate";

/**
 * WEB-125 review O-1: the decision loop of consumeRequestGate, WITHOUT a database.
 * A fake pool answers the five statements the function sends; the counter rows it
 * returns are whatever the test says, so the refusal logic (longest wait, the rule
 * that sets it, and fail-closed on an unreadable expiry) is exercised on its own.
 * The database-backed behaviour stays in tests/request-gate.test.ts (CI only).
 */

type Row = { hits: number; expires_at: Date };

function fakePool(rows: Record<string, Row>) {
  const query = vi.fn(async (sql: string, params?: unknown[]) => {
    if (sql.startsWith("BEGIN") || sql === "COMMIT" || sql.startsWith("SET LOCAL")) return { rows: [] };
    if (sql.includes("INSERT INTO request_gate_salts")) return { rows: [{ salt: Buffer.alloc(32, 7) }] };
    if (sql.includes("INSERT INTO request_gate_buckets")) {
      const scopes = (params as unknown[])[1] as string[];
      return { rows: scopes.map((scope) => ({ scope, ...rows[scope] })) };
    }
    throw new Error(`unexpected statement: ${sql.slice(0, 40)}`);
  });
  const release = vi.fn();
  return { pool: { connect: async () => ({ query, release }) } as never, query, release };
}

// 2026-12-01 01:00:00Z: the UTC day ends in 23 h (82 800 s).
const NOW = new Date("2026-12-01T01:00:00.000Z");
const at = (secondsFromNow: number) => new Date(NOW.getTime() + secondsFromNow * 1000);
const HOUR: GateRule = { scope: "t_hour", limit: 5, windowSeconds: 3600 };
const DAY: GateRule = { scope: "t_day", limit: 4, windowSeconds: 86_400 };

beforeEach(() => resetRequestGateCache());

describe("consumeRequestGate decision (no database)", () => {
  it("allows when no rule is exceeded", async () => {
    const { pool } = fakePool({ t_hour: { hits: 5, expires_at: at(3600) }, t_day: { hits: 4, expires_at: at(86_400) } });
    await expect(consumeRequestGate(pool, "subject", [HOUR, DAY], { now: NOW })).resolves.toEqual({ allowed: true });
  });

  it("refuses with the LONGEST wait and names the rule that sets it", async () => {
    // Both rules are exceeded: the hour rule's wait is 3600 s, the day rule's is the 82 800 s to UTC midnight.
    const { pool } = fakePool({ t_hour: { hits: 6, expires_at: at(3600) }, t_day: { hits: 6, expires_at: at(86_400) } });
    await expect(consumeRequestGate(pool, "subject", [HOUR, DAY], { now: NOW })).resolves.toEqual({
      allowed: false,
      scope: "t_day",
      retryAfterSeconds: 82_800,
    });
  });

  it("names the first exceeded rule on a tie", async () => {
    const { pool } = fakePool({ t_hour: { hits: 6, expires_at: at(600) }, t_day: { hits: 6, expires_at: at(600) } });
    await expect(consumeRequestGate(pool, "subject", [HOUR, DAY], { now: NOW })).resolves.toEqual({
      allowed: false,
      scope: "t_hour",
      retryAfterSeconds: 600,
    });
  });

  it("refuses on the one exceeded rule with its own wait (and at least one second)", async () => {
    const { pool } = fakePool({ t_hour: { hits: 5, expires_at: at(3600) }, t_day: { hits: 5, expires_at: at(0) } });
    await expect(consumeRequestGate(pool, "subject", [HOUR, DAY], { now: NOW })).resolves.toEqual({
      allowed: false,
      scope: "t_day",
      retryAfterSeconds: 1,
    });
  });

  it("fails CLOSED (RequestGateUnavailableError, never allowed) when an exceeded rule's expiry is unreadable", async () => {
    const { pool, release } = fakePool({ t_hour: { hits: 5, expires_at: at(3600) }, t_day: { hits: 5, expires_at: new Date(Number.NaN) } });
    await expect(consumeRequestGate(pool, "subject", [HOUR, DAY], { now: NOW })).rejects.toBeInstanceOf(RequestGateUnavailableError);
    // The connection is destroyed, not handed back to the pool.
    expect(release).toHaveBeenCalledWith(true);
  });

  it("lead rules: the 6th attempt (hour 3 and day 5 both exceeded) is told the day's wait, not the hour's", async () => {
    const { pool } = fakePool({
      lead_ip_hour: { hits: 6, expires_at: at(3600) },
      lead_ip_day: { hits: 6, expires_at: at(86_400) },
    });
    const decision = await consumeRequestGate(pool, "subject", [GATE_RULES.leadIpHour, GATE_RULES.leadIpDay], { now: NOW });
    expect(decision).toEqual({ allowed: false, scope: "lead_ip_day", retryAfterSeconds: 82_800 });
    expect(decision.allowed === false && decision.retryAfterSeconds).toBeGreaterThan(3600);
  });

  it("an unreadable expiry on a rule that is NOT exceeded does not matter", async () => {
    const { pool } = fakePool({ t_hour: { hits: 1, expires_at: new Date(Number.NaN) }, t_day: { hits: 1, expires_at: at(86_400) } });
    await expect(consumeRequestGate(pool, "subject", [HOUR, DAY], { now: NOW })).resolves.toEqual({ allowed: true });
  });
});
