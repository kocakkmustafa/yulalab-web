import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { linkOf } from "./helpers/request-link";

/* YL-092: how many requests of one kind use the database at once, and which requests come to it at all. */
const root = path.resolve(import.meta.dirname, "..");
const state = vi.hoisted(() => ({ pools: 0, query: async (): Promise<{ rows: unknown[]; rowCount: number }> => ({ rows: [], rowCount: 0 }) }));
vi.mock("@/server/db", async (original) => ({
  ...(await original<typeof import("@/server/db")>()),
  isDatabaseConfigured: () => true,
  getPool: async () => {
    state.pools += 1;
    return { query: () => state.query() };
  },
}));

let places: typeof import("@/server/places");
beforeEach(async () => {
  vi.resetModules();
  state.pools = 0;
  state.query = async () => ({ rows: [{ answer: false }], rowCount: 1 });
  places = await import("@/server/places");
  vi.stubEnv("DATA_REQUEST_TOKEN_CURRENT_KEY_ID", "k1");
  vi.stubEnv("DATA_REQUEST_TOKEN_CURRENT_SECRET", "s".repeat(32));
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** Work that ends when it is told to. */
function held() {
  let end!: () => void;
  const done = new Promise<void>((resolve) => { end = resolve; });
  return { work: () => done, end };
}

describe("places", () => {
  it("four at once, the next one waits and comes in when one is done; the other kind has its own", async () => {
    const holders = Array.from({ length: 4 }, held);
    const running = holders.map(({ work }) => places.inPlace("links", 0, work));
    const next = vi.fn(async () => "in");
    const waiting = places.inPlace("links", 5_000, next);
    await expect(places.inPlace("counts", 0, async () => "other")).resolves.toBe("other");
    expect(next).not.toHaveBeenCalled();
    holders[2].end();
    await expect(waiting).resolves.toBe("in");
    holders.forEach(({ end }) => end());
    await Promise.all(running);
  });

  it("who came first comes in first, and nobody who comes later is faster", async () => {
    vi.useFakeTimers();
    const holders = Array.from({ length: 4 }, held);
    const running = holders.map(({ work }) => places.inPlace("links", 0, work));
    const order: number[] = [];
    const all: Promise<unknown>[] = [];
    for (let i = 0; i < 6; i += 1) {
      all.push(places.inPlace("links", 3_000, async () => { order.push(i); await new Promise((resolve) => setTimeout(resolve, 40)); }));
      await vi.advanceTimersByTimeAsync(7); // Each looks at a moment of its own.
    }
    holders[0].end();
    // The place is free, and still somebody new does not get it before those who wait.
    await expect(places.inPlace("links", 0, async () => "in")).rejects.toBeInstanceOf(places.NoPlaceError);
    await vi.advanceTimersByTimeAsync(2_000);
    await Promise.all(all);
    expect(order).toEqual([0, 1, 2, 3, 4, 5]);
    holders.forEach(({ end }) => end());
    await Promise.all(running);
  });

  it("who waits and is ended by the runtime holds nobody up for longer than a quarter of a second", async () => {
    vi.useFakeTimers();
    const holders = Array.from({ length: 4 }, held);
    const running = holders.map(({ work }) => places.inPlace("links", 0, work));
    const gone = vi.fn(async () => undefined);
    void places.inPlace("links", 3_000, gone);
    vi.clearAllTimers(); // It never looks again.
    const next = vi.fn(async () => "in");
    const waiting = places.inPlace("links", 3_000, next);
    holders[0].end();
    await vi.advanceTimersByTimeAsync(200);
    expect(next).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    await expect(waiting).resolves.toBe("in");
    expect(gone).not.toHaveBeenCalled();
    holders.forEach(({ end }) => end());
    await Promise.all(running);
  });

  it("a look costs a few steps, however many wait", async () => {
    vi.useFakeTimers(); // Nobody looks a second time before the counting is over.
    const holders = Array.from({ length: 4 }, held);
    const running = holders.map(({ work }) => places.inPlace("links", 0, work));
    const all: Promise<unknown>[] = [];
    /** The steps through any list while `n` more come, each with one look. */
    const stepsOf = (n: number) => {
      let steps = 0;
      const each = Map.prototype[Symbol.iterator];
      Map.prototype[Symbol.iterator] = function (this: Map<unknown, unknown>) {
        const entries = each.call(this);
        const next = entries.next.bind(entries);
        entries.next = () => { steps += 1; return next(); };
        return entries;
      };
      try {
        for (let i = 0; i < n; i += 1) all.push(places.inPlace("links", 50, async () => undefined).catch((error: Error) => error.name));
      } finally {
        Map.prototype[Symbol.iterator] = each;
      }
      return steps;
    };
    const full = stepsOf(300);
    holders[0].end();
    await running[0];
    const oneFree = stepsOf(300);
    // Up to five through the holders, one or two through who waits. Through the whole list it would be 45,000 and more.
    for (const steps of [full, oneFree]) {
      expect(steps).toBeGreaterThanOrEqual(300);
      expect(steps).toBeLessThanOrEqual(300 * 8);
    }
    await vi.advanceTimersByTimeAsync(100);
    await Promise.all(all);
    holders.forEach(({ end }) => end());
    await Promise.all(running);
  });

  it("who finds none in time is told so, and the work never began", async () => {
    const holders = Array.from({ length: 2 }, held);
    const running = holders.map(({ work }) => places.inPlace("counts", 0, work));
    const work = vi.fn(async () => undefined);
    await expect(places.inPlace("counts", 60, work)).rejects.toBeInstanceOf(places.NoPlaceError);
    expect(work).not.toHaveBeenCalled();
    holders.forEach(({ end }) => end());
    await Promise.all(running);
  });

  it("an error gives the place back and is handed on", async () => {
    for (let i = 0; i < 9; i += 1) await expect(places.inPlace("links", 0, async () => { throw new Error("work"); })).rejects.toThrow("work");
    await expect(places.inPlace("links", 0, async () => "in")).resolves.toBe("in");
  });

  it("a place whose holder never comes back is free again after twenty seconds, and a late holder frees only its own", async () => {
    vi.useFakeTimers();
    const lost = Array.from({ length: 4 }, held);
    const running = lost.map(({ work }) => places.inPlace("links", 0, work));
    vi.advanceTimersByTime(places.HELD_AT_MOST_MS - 1);
    await expect(places.inPlace("links", 0, async () => "in")).rejects.toBeInstanceOf(places.NoPlaceError);
    vi.advanceTimersByTime(1);
    const now = Array.from({ length: 4 }, held);
    const second = now.map(({ work }) => places.inPlace("links", 0, work));
    lost.forEach(({ end }) => end());
    await Promise.all(running);
    await expect(places.inPlace("links", 0, async () => "in")).rejects.toBeInstanceOf(places.NoPlaceError);
    now.forEach(({ end }) => end());
    await Promise.all(second);
  });
});

let caller = 0;
/** Each call from another address. */
const post = (address: string, body: unknown) => new Request(`https://yulalab.com${address}`, {
  method: "POST", body: JSON.stringify(body),
  headers: { "content-type": "application/json", origin: "https://yulalab.com", "sec-fetch-site": "same-origin", "x-forwarded-for": `198.51.100.${(caller += 1)}`, cookie: "yula_count_visits=yes; yula_count_speed=yes" },
});

describe("the link of a data request", () => {
  const open = async (token: string) => {
    const { POST } = await import("@/app/api/data-request/route");
    const response = await POST(post("/api/data-request", { token }));
    return [response.status, await response.json()];
  };
  const no = [200, { verified: false }];

  it("asks the database only when it is one of ours that has not ended; the answer is the same", async () => {
    const token = "ab".repeat(32);
    const old = linkOf(token, undefined, new Date(Date.now() - 26 * 3_600_000));
    for (const link of ["x", token, "ab".repeat(52), linkOf(token, "t".repeat(32)), old]) expect(await open(link)).toEqual(no);
    expect(state.pools).toBe(0);
    expect(await open(linkOf(token))).toEqual(no);
    expect(state.pools).toBe(1);
  });

  it("the same one is asked about thirty times a minute, another one is not touched by that", async () => {
    const link = linkOf("cd".repeat(32));
    for (let i = 0; i < 30; i += 1) expect(await open(link)).toEqual(no);
    expect((await open(link))[0]).toBe(429);
    expect(state.pools).toBe(30);
    expect(await open(linkOf("ce".repeat(32)))).toEqual(no);
  });

  it("without a safe key nobody is told that a link is wrong", async () => {
    const link = linkOf("ab".repeat(32));
    vi.stubEnv("DATA_REQUEST_TOKEN_CURRENT_SECRET", "short");
    expect((await open(link))[0]).toBe(503);
    expect(state.pools).toBe(0);
  });
});

describe("counting", () => {
  const release = "a1".repeat(20);
  it.each([
    ["/api/events", () => import("@/app/api/events/route"), { v: 1, event: "product_view", locale: "tr", page: "/projects/lifeos", product: "lifeos", session: "deadbeef".repeat(4) }],
    ["/api/field-speed", () => import("@/app/api/field-speed/route"), { v: 1, release, device: "phone", page: "home", lcp: 1300, inp: 190, cls: 8 }],
  ] as const)("%s: two at once; who finds no place is told that nothing was stored, and that is no fault to report", async (address, route, body) => {
    for (const [name, value] of Object.entries({
      NEXT_PUBLIC_ATTRIBUTION_ENABLED: "1", NEXT_PUBLIC_FIELD_SPEED_ENABLED: "1", YULA_BUILD_SHA: release, ATTRIBUTION_SECRET: "test-secret-not-a-real-one",
      YULA_DATABASE_SCHEMA: "t_none", YULA_TALLY_DATABASE_URL: "postgres://tally@127.0.0.1:9/x",
    })) vi.stubEnv(name, value);
    const { POST } = await route();
    const ask = async () => (await POST(post(address, body))).status;
    let end!: () => void;
    const slow = new Promise<void>((resolve) => { end = resolve; });
    state.query = async () => { await slow; return { rows: [], rowCount: 1 }; };
    const first = Array.from({ length: 2 }, ask);
    await vi.waitFor(() => expect(state.pools).toBe(2));
    expect(await ask()).toBe(503);
    expect(state.pools).toBe(2);
    expect(console.error).not.toHaveBeenCalled();
    end();
    expect(await Promise.all(first)).toEqual([202, 202]);
    expect(await ask()).toBe(202);
  });
});

describe("every way to the database without a proof of work or a secret", () => {
  it("goes through a place", () => {
    // Both counting routes have only this one way, and no login of a form.
    for (const route of ["events", "field-speed"]) {
      const code = readFileSync(path.join(root, `src/app/api/${route}/route.ts`), "utf8");
      expect(code, route).toMatch(/\bcount\(\(pool\) =>/);
      expect(code, route).not.toMatch(/getPool|isDatabaseConfigured|"intake"/);
    }
    const read = (file: string) => readFileSync(path.join(root, file), "utf8");
    expect(read("src/server/tally.ts")).toMatch(/inPlace\("counts", COUNT_WAIT_MS, withDatabase\(async \(\) => \{[^}]*getPool\("tally"\)/);
    // The body of a delivery message is read inside the place already.
    expect(read("src/app/api/mail/events/route.ts")).toMatch(/inPlace\("deliveries", PLACE_WAIT_MS, withDatabase\(async \(\): Promise<Response> => \{\n +const read = await readBounded\(/);
    // A data request comes to its proof of work with the first line that has one; the sender works after an answer "yes".
    const open = read("src/app/api/data-request/route.ts").split("await verifyAltchaPayload(")[0].split("\n").filter((line) => line.includes("getPool(") && !line.includes("drainWithLease("));
    expect(open).toHaveLength(1);
    expect(open[0]).toContain('inPlace("links", ');
  });
});
