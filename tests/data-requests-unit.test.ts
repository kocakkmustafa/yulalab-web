import { describe, expect, it, vi } from "vitest";
import {
  completeDataRequest,
  DATA_REQUEST_PRODUCTS,
  DataRequestUnauthorizedError,
  hashToken,
  isDataRequestProduct,
  normalizeDataRequestEmail,
  purgeExpiredVerifications,
  STAFF_NOTICE_EVENT,
  VERIFIED_OPEN_REQUEST_MAX_DAYS,
  verifyDataRequest,
} from "@/server/data-requests";

const NOW = new Date("2026-12-15T12:00:00Z");
const TOKEN = "ab".repeat(32);
const ID = "123e4567-e89b-12d3-a456-426614174000";
// Not a secret: a throwaway string that exists only inside this test file.
const ENV = {
  DATA_REQUEST_COMPLETION_SECRET: "unit-test-completion-credential",
  DATA_REQUEST_COMPLETION_EXPIRES_AT: "2026-12-16T00:00:00Z",
};

type Answer = { rowCount?: number | null; rows?: unknown[] } | Error;
function db(...answers: Answer[]) {
  const query = vi.fn(async () => {
    const next = answers.shift();
    if (next instanceof Error) throw next;
    return next ?? { rowCount: 0, rows: [] };
  });
  return { query: query as never, calls: query };
}
const pgError = (code: string) => Object.assign(new Error(`pg ${code}`), { code });

describe("small helpers", () => {
  it("normalizes an address by trimming and lower-casing", () => {
    expect(normalizeDataRequestEmail("  Ada@Example.COM \n")).toBe("ada@example.com");
  });

  it("accepts only the listed products", () => {
    expect([...DATA_REQUEST_PRODUCTS]).toEqual(["lifeos", "motion"]);
    expect(isDataRequestProduct("lifeos")).toBe(true);
    expect(isDataRequestProduct("motion")).toBe(true);
    for (const bad of ["ostinato", "LIFEOS", "", null, undefined, 5, {}]) {
      expect(isDataRequestProduct(bad), String(bad)).toBe(false);
    }
  });

  it("hashes a token to sha256 hex, never the token itself", () => {
    const hash = hashToken(TOKEN);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toBe(TOKEN);
    expect(hashToken(TOKEN)).toBe(hash);
  });
});

describe("verifyDataRequest", () => {
  it("answers { verified: false } for a malformed token without querying", async () => {
    const { query, calls } = db();
    for (const bad of ["", "short", "AB".repeat(32), `${TOKEN}0`, "zz".repeat(32)]) {
      await expect(verifyDataRequest({ query }, bad, { now: NOW }), bad).resolves.toEqual({ verified: false });
    }
    expect(calls).not.toHaveBeenCalled();
  });

  it("verifies exactly one row, querying with the hash and not the token", async () => {
    const { query, calls } = db({ rowCount: 1 });
    await expect(verifyDataRequest({ query }, TOKEN, { now: NOW })).resolves.toEqual({ verified: true });
    const [sql, values] = calls.mock.calls[0] as unknown as [string, unknown[]];
    expect(sql).toContain(STAFF_NOTICE_EVENT);
    expect(values).toEqual([hashToken(TOKEN), NOW]);
  });

  it("gives the same shape for an unknown, spent or expired token", async () => {
    const { query } = db({ rowCount: 0 });
    await expect(verifyDataRequest({ query }, TOKEN, { now: NOW })).resolves.toEqual({ verified: false });
  });

  it("falls back to the plain update before migration 0012 (23514)", async () => {
    const { query, calls } = db(pgError("23514"), { rowCount: 1 });
    await expect(verifyDataRequest({ query }, TOKEN, { now: NOW })).resolves.toEqual({ verified: true });
    expect(calls).toHaveBeenCalledTimes(2);
    expect(String((calls.mock.calls[1] as unknown[])[0])).not.toContain(STAFF_NOTICE_EVENT);
  });

  it("rethrows any other database error", async () => {
    const { query, calls } = db(pgError("57014"));
    await expect(verifyDataRequest({ query }, TOKEN, { now: NOW })).rejects.toThrow("pg 57014");
    expect(calls).toHaveBeenCalledTimes(1);
  });
});

describe("completeDataRequest", () => {
  const input = { requestId: ID, assignedTo: "owner_1", product: "motion" as const, credential: ENV.DATA_REQUEST_COMPLETION_SECRET };

  it("refuses without a configured secret, whatever is presented", async () => {
    const { query, calls } = db();
    await expect(completeDataRequest({ query }, { ...input, credential: "" }, { now: NOW, env: {} })).rejects.toBeInstanceOf(
      DataRequestUnauthorizedError,
    );
    expect(calls).not.toHaveBeenCalled();
  });

  it("refuses an unset secret although the expiry is valid", async () => {
    const { query, calls } = db();
    const env = { ...ENV, DATA_REQUEST_COMPLETION_SECRET: "" };
    await expect(completeDataRequest({ query }, { ...input, credential: "" }, { now: NOW, env })).rejects.toBeInstanceOf(
      DataRequestUnauthorizedError,
    );
    expect(calls).not.toHaveBeenCalled();
  });

  it.each(["2026-12-15T12:00:00Z", "2026-12-15T11:59:59.999Z", "2027-13-01T00:00:00Z", "2027-02-31T00:00:00Z", "2027-01-01", "never", ""])(
    "refuses the right credential when its expiry is %j (now is 2026-12-15T12:00:00Z)",
    async (expiry) => {
      const { query, calls } = db();
      const env = { ...ENV, DATA_REQUEST_COMPLETION_EXPIRES_AT: expiry };
      await expect(completeDataRequest({ query }, input, { now: NOW, env })).rejects.toBeInstanceOf(DataRequestUnauthorizedError);
      expect(calls).not.toHaveBeenCalled();
    },
  );

  it("accepts the credential until the last millisecond before its expiry", async () => {
    const env = { ...ENV, DATA_REQUEST_COMPLETION_EXPIRES_AT: "2026-12-15T12:00:00.001Z" };
    await expect(completeDataRequest({ query: db({ rowCount: 1 }).query }, input, { now: NOW, env })).resolves.toBe(true);
  });

  it("refuses a wrong or different-length credential the same way", async () => {
    const { query, calls } = db();
    for (const credential of ["wrong-credential-of-another-length", "x".repeat(ENV.DATA_REQUEST_COMPLETION_SECRET.length)]) {
      await expect(completeDataRequest({ query }, { ...input, credential }, { now: NOW, env: ENV })).rejects.toThrow(
        "data request completion refused",
      );
    }
    expect(calls).not.toHaveBeenCalled();
  });

  it("rejects a malformed id or owner after the credential check", async () => {
    const { query, calls } = db();
    await expect(completeDataRequest({ query }, { ...input, requestId: "nope" }, { now: NOW, env: ENV })).rejects.toBeInstanceOf(
      RangeError,
    );
    // 36 characters of the right alphabet but not a UUID: refused here (400), not left to the database (22P02 -> 503).
    await expect(completeDataRequest({ query }, { ...input, requestId: "-".repeat(36) }, { now: NOW, env: ENV })).rejects.toBeInstanceOf(
      RangeError,
    );
    await expect(completeDataRequest({ query }, { ...input, assignedTo: "has space" }, { now: NOW, env: ENV })).rejects.toBeInstanceOf(
      RangeError,
    );
    await expect(completeDataRequest({ query }, { ...input, assignedTo: "" }, { now: NOW, env: ENV })).rejects.toBeInstanceOf(
      RangeError,
    );
    expect(calls).not.toHaveBeenCalled();
  });

  it("completes a verified request and reports whether this call did it", async () => {
    const done = db({ rowCount: 1 });
    await expect(completeDataRequest({ query: done.query }, input, { now: NOW, env: ENV })).resolves.toBe(true);
    expect((done.calls.mock.calls[0] as unknown[])[1]).toEqual([ID, "owner_1", NOW, "motion"]);
    const again = db({ rowCount: 0 });
    await expect(completeDataRequest({ query: again.query }, input, { now: NOW, env: ENV })).resolves.toBe(false);
  });
});

describe("purgeExpiredVerifications", () => {
  it("returns the affected count of the current statement", async () => {
    const { query, calls } = db({ rows: [{ affected: 7 }] });
    await expect(purgeExpiredVerifications({ query }, NOW)).resolves.toBe(7);
    expect((calls.mock.calls[0] as unknown[])[1]).toEqual([NOW, VERIFIED_OPEN_REQUEST_MAX_DAYS]);
  });

  it("returns 0 when the statement answers nothing", async () => {
    const { query } = db({ rows: [] });
    await expect(purgeExpiredVerifications({ query }, NOW)).resolves.toBe(0);
  });

  it("falls back to the legacy expiry before the queue columns exist (42703)", async () => {
    const { query, calls } = db(pgError("42703"), { rowCount: 3 });
    await expect(purgeExpiredVerifications({ query }, NOW)).resolves.toBe(3);
    // The primary statement needs the 0004 queue column; the legacy one must not
    // touch it (nor the purge_at delete half), or it would fail the same way.
    const primary = String((calls.mock.calls[0] as unknown[])[0]);
    const legacy = String((calls.mock.calls[1] as unknown[])[0]);
    expect(primary).toContain("verification_queue_expires_at");
    expect(legacy).not.toContain("verification_queue_expires_at");
    expect(legacy).not.toContain("DELETE");
    expect(legacy).toContain("verification_expires_at <= $1");
    expect((calls.mock.calls[1] as unknown[])[1]).toEqual([NOW]);
  });

  it("treats a missing legacy rowCount as 0", async () => {
    const { query } = db(pgError("42703"), { rowCount: null });
    await expect(purgeExpiredVerifications({ query }, NOW)).resolves.toBe(0);
  });

  it("aborts on any other database error", async () => {
    const { query } = db(pgError("08006"));
    await expect(purgeExpiredVerifications({ query }, NOW)).rejects.toThrow("pg 08006");
  });
});
