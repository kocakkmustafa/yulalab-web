import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { claimOnce, onceKey, OnceClaimUnavailableError } from "@/server/once-claim";

type Query = { text: string; values?: unknown[] };

function fakeDb(opts: { rowCount?: number; connectDelayMs?: number; failOn?: "claim" | "connect" } = {}) {
  const queries: Query[] = [];
  const release = vi.fn();
  const client = {
    query: vi.fn(async (text: string, values?: unknown[]) => {
      queries.push({ text, values });
      if (opts.failOn === "claim" && text.includes("INSERT")) throw new Error("boom");
      return { rowCount: opts.rowCount ?? 1 };
    }),
    release,
  };
  const db = {
    connect: vi.fn(async () => {
      if (opts.failOn === "connect") throw new Error("no connection");
      if (opts.connectDelayMs) await new Promise((r) => setTimeout(r, opts.connectDelayMs));
      return client;
    }),
  };
  return { db: db as never, client, queries, release };
}

const NOW = new Date("2026-12-15T12:00:00Z");

describe("onceKey", () => {
  it("is a 64-char hex digest that depends on scope and token", () => {
    const a = onceKey("altcha_used", "tok");
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(onceKey("altcha_used", "tok")).toBe(a);
    expect(onceKey("other", "tok")).not.toBe(a);
    expect(onceKey("altcha_used", "tok2")).not.toBe(a);
  });

  it("does not let scope and token run together", () => {
    expect(onceKey("ab", "c")).not.toBe(onceKey("a", "bc"));
  });
});

describe("claimOnce (WEB-075, fake pool)", () => {
  beforeEach(() => vi.useRealTimers());
  afterEach(() => vi.useRealTimers());

  it("returns true on first use and records the digest, not the token", async () => {
    const { db, queries, release } = fakeDb({ rowCount: 1 });
    await expect(claimOnce(db, "altcha_used", "secret-token", 360, { now: NOW })).resolves.toBe(true);
    expect(queries[0].text).toContain("BEGIN");
    expect(queries[0].text).toContain("statement_timeout = 1000");
    const claim = queries[1];
    expect(claim.values).toEqual([onceKey("altcha_used", "secret-token"), "altcha_used", NOW, 360]);
    expect(JSON.stringify(queries)).not.toContain("secret-token");
    expect(queries[2].text).toBe("COMMIT");
    expect(release).toHaveBeenCalledWith(false);
  });

  it("returns false on a replay (the insert hit the existing key)", async () => {
    const { db } = fakeDb({ rowCount: 0 });
    await expect(claimOnce(db, "altcha_used", "tok", 60, { now: NOW })).resolves.toBe(false);
  });

  it("rejects bad input before touching the pool", async () => {
    const { db } = fakeDb();
    const bad: Array<[string, string, number, { now: Date; timeoutMs?: number }]> = [
      ["Bad Scope", "t", 60, { now: NOW }],
      ["", "t", 60, { now: NOW }],
      ["a".repeat(33), "t", 60, { now: NOW }],
      ["scope", "", 60, { now: NOW }],
      ["scope", "t", 0, { now: NOW }],
      ["scope", "t", 1.5, { now: NOW }],
      ["scope", "t", 24 * 3600 + 1, { now: NOW }],
      ["scope", "t", 60, { now: new Date("invalid") }],
      ["scope", "t", 60, { now: NOW, timeoutMs: 0 }],
      ["scope", "t", 60, { now: NOW, timeoutMs: 60_001 }],
      ["scope", "t", 60, { now: NOW, timeoutMs: 1.5 }],
    ];
    for (const [scope, token, ttl, opts] of bad) {
      await expect(claimOnce(db, scope, token, ttl, opts), `${scope}/${ttl}`).rejects.toBeInstanceOf(
        OnceClaimUnavailableError,
      );
    }
    expect((db as { connect: ReturnType<typeof vi.fn> }).connect).not.toHaveBeenCalled();
  });

  it("accepts the edge values of the ttl range", async () => {
    for (const ttl of [1, 24 * 3600]) {
      const { db } = fakeDb();
      await expect(claimOnce(db, "s", "t", ttl, { now: NOW })).resolves.toBe(true);
    }
  });

  it("maps a query failure to unavailable and destroys the connection", async () => {
    const { db, release } = fakeDb({ failOn: "claim" });
    await expect(claimOnce(db, "s", "t", 60, { now: NOW })).rejects.toBeInstanceOf(OnceClaimUnavailableError);
    expect(release).toHaveBeenCalledWith(true);
  });

  it("maps a connect failure to unavailable", async () => {
    const { db } = fakeDb({ failOn: "connect" });
    await expect(claimOnce(db, "s", "t", 60, { now: NOW })).rejects.toThrow("once-claim unavailable");
  });

  it("gives up after timeout + 250 ms and gives back unused a connection that arrives late", async () => {
    vi.useFakeTimers();
    try {
      const { db, release, queries } = fakeDb({ connectDelayMs: 400 });
      const outcome = claimOnce(db, "s", "t", 60, { now: NOW, timeoutMs: 50 }).then(
        () => "claimed",
        (error: unknown) => error,
      );
      // 299 ms: still inside timeout (50) + 250, so nothing has given up yet.
      await vi.advanceTimersByTimeAsync(299);
      expect(release).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(await outcome).toBeInstanceOf(OnceClaimUnavailableError);
      // The connection only arrives at 400 ms: it gets no work and goes
      // back to the pool in good order.
      await vi.advanceTimersByTimeAsync(200);
      expect(queries).toHaveLength(0);
      expect(release).toHaveBeenCalledExactlyOnceWith();
    } finally {
      vi.useRealTimers();
    }
  });

  it("destroys the connection when a statement is still under way after timeout + 250 ms", async () => {
    vi.useFakeTimers();
    const { db, client, release } = fakeDb();
    client.query.mockImplementation(() => new Promise(() => undefined));
    const outcome = claimOnce(db, "s", "t", 60, { now: NOW, timeoutMs: 50 }).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(299);
    expect(release).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await outcome).toBeInstanceOf(OnceClaimUnavailableError);
    expect(release).toHaveBeenCalledExactlyOnceWith(true);
  });
});
