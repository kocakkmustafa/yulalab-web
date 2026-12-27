import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Pool, PoolClient } from "pg";
import {
  DRAIN_DB_TIMEOUT_MS,
  acquireClient,
  boundedQueries,
  withinBudget,
} from "@/server/mail-budget";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("withinBudget", () => {
  it("returns the operation result and leaves no timer behind", async () => {
    const onTimeout = vi.fn();
    const result = await withinBudget(
      async () => "ok",
      performance.now() + 5_000,
      1_000,
      "query",
      onTimeout,
    );
    expect(result).toBe("ok");
    expect(vi.getTimerCount()).toBe(0);
    expect(onTimeout).not.toHaveBeenCalled();
  });

  it("refuses to start when the deadline has already passed", async () => {
    const operation = vi.fn(async () => "never");
    await expect(
      withinBudget(operation, performance.now() - 1, 1_000, "send", vi.fn()),
    ).rejects.toThrow("mail send deadline exceeded");
    expect(operation).not.toHaveBeenCalled();
  });

  it("times out a hung operation, notifies the caller, and ignores its late rejection", async () => {
    const onTimeout = vi.fn();
    let rejectLate!: (e: Error) => void;
    const pending = withinBudget(
      () => new Promise<string>((_, reject) => { rejectLate = reject; }),
      performance.now() + 10_000,
      250,
      "query",
      onTimeout,
    );
    const assertion = expect(pending).rejects.toMatchObject({
      name: "MailDrainTimeoutError",
      stage: "query",
    });
    await vi.advanceTimersByTimeAsync(250);
    await assertion;
    expect(onTimeout).toHaveBeenCalledTimes(1);
    rejectLate(new Error("late"));
    await vi.advanceTimersByTimeAsync(0); // no unhandled rejection escapes
  });

  it("propagates an operation failure instead of a timeout", async () => {
    await expect(
      withinBudget(
        async () => { throw new Error("boom"); },
        performance.now() + 5_000,
        1_000,
        "query",
        vi.fn(),
      ),
    ).rejects.toThrow("boom");
  });
});

describe("acquireClient", () => {
  it("hands back the pooled client when the budget allows", async () => {
    const client = { release: vi.fn() } as unknown as PoolClient;
    const pool = { connect: vi.fn(async () => client) } as unknown as Pool;
    await expect(acquireClient(pool, performance.now() + 5_000)).resolves.toBe(client);
    expect(client.release).not.toHaveBeenCalled();
  });

  it("gives back unused a client that connected after the deadline", async () => {
    const client = { release: vi.fn() } as unknown as PoolClient;
    const pool = {
      connect: vi.fn(async () => {
        vi.setSystemTime(Date.now() + 10_000);
        vi.advanceTimersByTime(0);
        return client;
      }),
    } as unknown as Pool;
    const deadline = performance.now() + 1;
    // Make performance.now() move past the deadline while connecting.
    const spy = vi.spyOn(performance, "now");
    spy.mockReturnValueOnce(deadline - 1).mockReturnValue(deadline + 100);
    await expect(acquireClient(pool, deadline)).rejects.toThrow("mail connect deadline exceeded");
    expect(client.release).toHaveBeenCalledExactlyOnceWith();
    spy.mockRestore();
  });
});

describe("boundedQueries", () => {
  it("forwards text and values to the client and returns its rows", async () => {
    const db = { query: vi.fn(async () => ({ rows: [{ n: 1 }], rowCount: 1 })) } as unknown as PoolClient;
    const q = boundedQueries(db, performance.now() + 5_000, vi.fn());
    const out = await q.query("SELECT $1", [7]);
    expect(db.query).toHaveBeenCalledWith("SELECT $1", [7]);
    expect(out.rows).toEqual([{ n: 1 }]);
  });

  it("flags the connection as poisoned when a query exceeds its own timeout", async () => {
    const onTimeout = vi.fn();
    const db = { query: vi.fn(() => new Promise(() => {})) } as unknown as PoolClient;
    const q = boundedQueries(db, performance.now() + 60_000, onTimeout);
    const assertion = expect(q.query("SELECT pg_sleep(9)")).rejects.toThrow("mail query deadline exceeded");
    await vi.advanceTimersByTimeAsync(DRAIN_DB_TIMEOUT_MS);
    await assertion;
    expect(onTimeout).toHaveBeenCalledTimes(1);
  });
});
