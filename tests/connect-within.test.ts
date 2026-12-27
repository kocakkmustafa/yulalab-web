import type { PoolClient } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectLimitMs, connectWithin, REQUEST_CONNECT_LIMIT_MS } from "@/server/connect-within";
import { createLead } from "@/server/leads";

/** YL-110: the limit for connecting, without a database. With one: tests/connect-within-db.test.ts. */
const NEVER = { connect: () => new Promise<PoolClient>(() => {}) };
const LEAD: Parameters<typeof createLead>[1] = {
  name: "Test", email: "someone@example.com", message: "Hello", intent: "product", locale: "en", noticeVersion: "test",
};

beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date"] }); });
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** How long it takes until the work gives up. */
async function givesUpAfter(work: () => Promise<unknown>): Promise<number> {
  const started = performance.now();
  let ended: number | undefined;
  work().then(() => {}, () => { ended = performance.now() - started; });
  await vi.advanceTimersByTimeAsync(20_000);
  if (ended === undefined) throw new Error("still waiting");
  return ended;
}

describe("the limit for connecting", () => {
  it("is the usual one where a pool outlives the request, and 3 s where a connection ends with it", async () => {
    expect(connectLimitMs(1_250)).toBe(1_250);
    expect(await givesUpAfter(() => createLead(NEVER, LEAD, { now: new Date() }))).toBe(1_000);
    vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" });
    expect(connectLimitMs(1_250)).toBe(REQUEST_CONNECT_LIMIT_MS);
    expect(connectLimitMs(4_000)).toBe(4_000);
    expect(await givesUpAfter(() => createLead(NEVER, LEAD, { now: new Date() }))).toBe(REQUEST_CONNECT_LIMIT_MS);
  });

  it("leaves no timer behind and takes a late refusal of the database in silence", async () => {
    const client = { release: vi.fn() } as unknown as PoolClient;
    expect(await connectWithin({ connect: async () => client } as never, 100)).toBe(client);
    expect(client.release).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    const late = { connect: () => new Promise<never>((_, reject) => setTimeout(() => reject(new Error("refused")), 200)) };
    expect(await givesUpAfter(() => connectWithin(late as never, 100))).toBe(100);
  });
});
