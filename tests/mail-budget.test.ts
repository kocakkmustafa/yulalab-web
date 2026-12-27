import "./helpers/sender-sendgrid";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  drainOutbox, DRAIN_BATCH_LIMIT, DRAIN_DB_TIMEOUT_MS,
  DRAIN_TIME_BUDGET_MS, SEND_TIMEOUT_MS, MailProviderRejectionError,
  type MailMessage, type MailTransport,
} from "@/server/mail";
import {
  DATA_REQUEST_MAIL_LIMIT,
  LEAD_DIGEST_RESERVE,
  LEAD_INSTANT_LIMIT,
  LEAD_MAIL_LIMIT,
  MAIL_RUN_LIMIT,
} from "@/server/mail-admission";
import { DRAIN_CONNECT_TIMEOUT_MS } from "@/server/mail-budget";
import { BEGIN_BOUNDED } from "@/server/mail-lease";
import { GET } from "@/app/api/mail/route";
import { deriveDataRequestToken, hashDataRequestToken } from "@/server/data-request-token";
import { FAKE_TEMPLATE_IDS, installFakeTemplateIds } from "./helpers/fake-template-ids";

installFakeTemplateIds();

const boundary = vi.hoisted(() => ({ pool: undefined as unknown }));
vi.mock("@/server/db", () => ({ getPool: () => boundary.pool, isDatabaseConfigured: () => true }));
// WEB-178: /api/mail authorises with authorisedForMail (MAIL_CRON_SECRET, CRON_SECRET fallback).
vi.mock("@/server/cron-auth", () => ({ authorisedByCronSecret: () => true, authorisedForMail: () => true }));

// Ordered I/O, not a SQL engine, locking, real provider or authorization test.
type Step = {
  sql: string | RegExp;
  rows?: Record<string, unknown>[];
  rowCount?: number;
  error?: Error;
  wait?: () => Promise<{ rows: Record<string, unknown>[]; rowCount: number }>;
};
const COUNT = /^SELECT count\(\*\) FILTER /;
const CLAIM = /^SELECT id, event_type, aggregate_id, payload_json, send_started_at::text AS marked_at FROM event_outbox /;
// Lead jobs carry no person's address (WEB-059 P4): the only lookup is "does the lead still exist".
const RECIPIENT = "SELECT 1 FROM leads WHERE id = $1";
const STAMP = /^UPDATE event_outbox SET delivered_at = greatest\(now\(\), created_at\), /;
// YL-061c2: the marker is committed before the send; only a clear refusal clears it.
const MARK: Step[] = [{ sql: /^UPDATE event_outbox SET send_started_at = now\(\) WHERE id = ANY\(\$1::uuid\[\]\) RETURNING /, rows: [{ at: "2026-10-19 12:00:00+00" }] }, { sql: "COMMIT" },
  { sql: "BEGIN" }, { sql: /^SELECT id FROM event_outbox WHERE id = ANY\(\$1::uuid\[\]\) AND delivered_at IS NULL .* FOR UPDATE$/, rowCount: 1 }];
const REJECTED = /^UPDATE event_outbox SET attempts = attempts \+ 1, send_started_at = NULL WHERE id = ANY/;
const UNCERTAIN = /^UPDATE event_outbox SET attempts = attempts \+ 1 WHERE id = ANY/;
// YL-061c3: a verification mail counts its attempt together with the marker, not with the outcome.
// Before it the request is read again under a lock: only one that still waits is mailed.
const MARK_COUNTED: Step[] = [{ sql: "SELECT 1 FROM data_requests WHERE id = $1 AND verification_state = 'pending' FOR UPDATE", rowCount: 1 },
  { ...MARK[0], sql: /^UPDATE event_outbox SET send_started_at = now\(\), attempts = attempts \+ 1 WHERE id = ANY/ }, ...MARK.slice(1)];
const UNCERTAIN_COUNTED = /^UPDATE event_outbox SET attempts = attempts WHERE id = ANY/;
function counts(n: number, blocked = 0, dead = 0): Step[] {
  return [{ sql: COUNT, rows: [{ deliverable: n, unaddressable: blocked, dead }] }];
}
function row(id: number) {
  return {
    id: `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`,
    event_type: "lead_internal_route", aggregate_id: `10000000-0000-4000-8000-${String(id).padStart(12, "0")}`,
    payload_json: { receiptId: `YL-TEST-${id}`, route: "studio", intent: "studio" },
  };
}
function transaction(id: number, tail: Step[] = [{ sql: STAMP, rowCount: 1 }, { sql: "COMMIT" }]): Step[] {
  return [{ sql: "BEGIN" }, { sql: CLAIM, rows: [row(id)] },
    { sql: RECIPIENT, rows: [{ "?column?": 1 }] }, ...MARK, ...tail];
}
// YL-061c1: the route takes the lease row first and releases it last.
const TAKE = /^SELECT owner IS NOT NULL AS held, .* FROM mail_drain_lease WHERE name = 'mail-drain' FOR UPDATE NOWAIT$/;
const LEASE: Step[] = [{ sql: "BEGIN" }, { sql: TAKE, rows: [{ held: false, live: false }] },
  { sql: /^UPDATE mail_drain_lease SET owner = \$1, /, rowCount: 1 }, { sql: "COMMIT" }];
const UNLEASE: Step[] = [{ sql: /^UPDATE mail_drain_lease SET owner = NULL, /, rowCount: 1 }];
const leased = (...groups: Step[][]): Step[][] => [LEASE, ...groups, UNLEASE];
function empty(): Step[] { return [{ sql: "BEGIN" }, { sql: CLAIM }, { sql: "COMMIT" }]; }
function client(steps: Step[]) {
  let cursor = 0;
  const query = vi.fn(async (input: string) => {
    expect(input).not.toBe("BEGIN"); // every transaction carries its server-side limits
    const sql = input.replace(BEGIN_BOUNDED, "BEGIN").replace(/\s+/g, " ").trim();
    const step = steps[cursor++];
    if (!step) throw new Error(`unexpected SQL: ${sql}`);
    if (typeof step.sql === "string") expect(sql).toBe(step.sql);
    else expect(sql).toMatch(step.sql);
    if (step.error) throw step.error;
    if (step.wait) return step.wait();
    return { rows: step.rows ?? [], rowCount: step.rowCount ?? step.rows?.length ?? 0 };
  });
  return { query, release: vi.fn(), consumed: () => expect(cursor).toBe(steps.length) };
}
function script(groups: Step[][], connectDelayMs = 0) {
  const clients = groups.map(client);
  let index = 0;
  const connect = vi.fn(async () => {
    if (connectDelayMs) await new Promise<void>((resolve) => setTimeout(resolve, connectDelayMs));
    const found = clients[index++];
    if (!found) throw new Error("unexpected connection");
    return found;
  });
  return {
    pool: { connect } as unknown as Parameters<typeof drainOutbox>[0], clients, connect,
    consumed() {
      expect(index).toBe(clients.length);
      for (const c of clients) { c.consumed(); expect(c.release).toHaveBeenCalledTimes(1); }
    },
  };
}
function transport(send: (message: MailMessage, options?: { signal?: AbortSignal }) => Promise<void>): MailTransport {
  return { configured: true, send: vi.fn(send) };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const templates = {
  SENDGRID_TEMPLATE_LEAD_INTERNAL_ROUTE_TR: FAKE_TEMPLATE_IDS.SENDGRID_TEMPLATE_LEAD_INTERNAL_ROUTE_TR,
  SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_TR: FAKE_TEMPLATE_IDS.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_TR,
  SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_EN: FAKE_TEMPLATE_IDS.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_EN,
};
beforeEach(() => {
  boundary.pool = undefined;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date"] });
  vi.setSystemTime(new Date("2026-10-19T12:00:00Z"));
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubEnv("YULA_MAIL_FROM", "yula@yulalab.com");
  vi.stubEnv("YULA_FROM_NAME", "Yula Lab");
  vi.stubEnv("YULA_REPLY_TO", "yula@yulalab.com");
  vi.stubEnv("YULA_LEADS_INTERNAL_ADDRESS", "yula@yulalab.com");
  vi.stubEnv("DATA_REQUEST_TOKEN_CURRENT_KEY_ID", "fixture-key");
  vi.stubEnv("DATA_REQUEST_TOKEN_CURRENT_SECRET", "fixture-only-secret-with-at-least-32-characters");
  vi.stubEnv("DATA_REQUEST_TOKEN_PREVIOUS_KEY_ID", "");
  vi.stubEnv("DATA_REQUEST_TOKEN_PREVIOUS_SECRET", "");
  vi.stubEnv("SENDGRID_API_KEY", "fixture-only-no-provider-key");
  for (const [key, value] of Object.entries(templates)) vi.stubEnv(key, value);
  vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("unexpected network use"); }));
});
afterEach(() => {
  vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks();
});

describe("bounded mail worker with actual modules and scripted I/O", () => {
  it("keeps the small drain batch independent of daily admission and reports the whole remainder", async () => {
    // Two separate buckets that add up to the provider ceiling: lead 40 (39 instant + 1 summary) + data requests 60.
    expect(MAIL_RUN_LIMIT).toBe(100); expect(LEAD_MAIL_LIMIT).toBe(40);
    expect(LEAD_INSTANT_LIMIT + LEAD_DIGEST_RESERVE + DATA_REQUEST_MAIL_LIMIT).toBe(MAIL_RUN_LIMIT);
    const s = script([counts(25), ...Array.from({ length: DRAIN_BATCH_LIMIT }, (_, i) => transaction(i + 1)), counts(15)]);
    const t = transport(async () => {});
    const result = await drainOutbox(s.pool, t);
    expect(result).toMatchObject({ delivered: 10, remaining: 15, aborted: false, uncertain: 0, budgetExhausted: false });
    expect(t.send).toHaveBeenCalledTimes(10); s.consumed();
  });

  it("stops successful slow sends within the total budget rather than performing100 nine-second sends", async () => {
    const s = script([counts(100), transaction(1), counts(99)]);
    const t = transport(async () => { await new Promise<void>((resolve) => setTimeout(resolve, 9_000)); });
    const started = performance.now(); const run = drainOutbox(s.pool, t);
    await vi.advanceTimersByTimeAsync(9_000);
    const result = await run;
    expect(result).toMatchObject({ delivered: 1, remaining: 99, budgetExhausted: true, aborted: false, uncertain: 0 });
    expect(performance.now() - started).toBeLessThanOrEqual(DRAIN_TIME_BUDGET_MS);
    expect(t.send).toHaveBeenCalledTimes(1); s.consumed();
  });

  it("uses monotonic elapsed time when the wall clock jumps", async () => {
    const s = script([counts(100), transaction(1), counts(99)]);
    const t = transport(async () => {
      vi.setSystemTime(new Date("2040-01-01T00:00:00Z"));
      await new Promise<void>((resolve) => setTimeout(resolve, 9_000));
      vi.setSystemTime(new Date("2000-01-01T00:00:00Z"));
    });
    const run = drainOutbox(s.pool, t); await vi.advanceTimersByTimeAsync(9_000);
    expect(await run).toMatchObject({ delivered: 1, budgetExhausted: true }); s.consumed();
  });

  it("commits a known HTTP rejection attempt and allows an independent next job", async () => {
    const s = script([counts(2), transaction(1, [{ sql: REJECTED, rowCount: 1 }, { sql: "COMMIT" }]), transaction(2), empty(), counts(1)]);
    let calls = 0;
    const result = await drainOutbox(s.pool, transport(async () => { if (calls++ === 0) throw new MailProviderRejectionError(400); }));
    expect(result).toMatchObject({ failed: 1, delivered: 1, remaining: 1, uncertain: 0, aborted: false }); s.consumed();
  });

  it("does not count a failure until its attempt transaction commits", async () => {
    const s = script([counts(2), transaction(1, [{ sql: REJECTED, rowCount: 1 }, { sql: "COMMIT", error: new Error("lost commit reply") }, { sql: "ROLLBACK" }]), counts(2)]);
    const t = transport(async () => { throw new MailProviderRejectionError(400); });
    expect(await drainOutbox(s.pool, t)).toMatchObject({ failed: 0, delivered: 0, uncertain: 0, aborted: true, remaining: 2 });
    expect(t.send).toHaveBeenCalledTimes(1); s.consumed();
  });

  it.each(["resolve", "reject"] as const)("abandons a send that ignores abort and safely consumes its late%s", async (settlement) => {
    const late = deferred<void>(); let signal: AbortSignal | undefined;
    const s = script([counts(2), transaction(1, [{ sql: UNCERTAIN, rowCount: 1 }, { sql: "COMMIT" }]), counts(2)]);
    const t = transport(async (_message, options) => { signal = options?.signal; return late.promise; });
    const run = drainOutbox(s.pool, t); await vi.advanceTimersByTimeAsync(SEND_TIMEOUT_MS);
    const result = await run;
    expect(result).toMatchObject({ delivered: 0, failed: 1, uncertain: 1, aborted: true, remaining: 2 });
    expect(signal?.aborted).toBe(true); expect(t.send).toHaveBeenCalledTimes(1);
    const snapshot = JSON.stringify(result);
    if (settlement === "resolve") late.resolve(); else late.reject(new Error("late response lost"));
    await vi.advanceTimersByTimeAsync(0);
    expect(JSON.stringify(result)).toBe(snapshot); s.consumed();
  });

  it("treats a network rejection as uncertain and starts no subsequent send", async () => {
    const s = script([counts(2), transaction(1, [{ sql: UNCERTAIN, rowCount: 1 }, { sql: "COMMIT" }]), counts(2)]);
    const t = transport(async () => { throw new TypeError("connection reset after request"); });
    expect(await drainOutbox(s.pool, t)).toMatchObject({ failed: 1, uncertain: 1, aborted: true });
    expect(t.send).toHaveBeenCalledTimes(1); s.consumed();
  });

  it("does not call a failed COMMIT a delivered message even when ROLLBACK answers", async () => {
    const s = script([counts(2), transaction(1), transaction(2, [{ sql: STAMP, rowCount: 1 }, { sql: "COMMIT", error: new Error("commit reply lost") }, { sql: "ROLLBACK" }]), counts(1)]);
    expect(await drainOutbox(s.pool, transport(async () => {}))).toMatchObject({ delivered: 1, uncertain: 1, aborted: true, remaining: 1 }); s.consumed();
  });

  it("reserves all three verification writes before allocating the send deadline", async () => {
    const queued = { ...row(1), event_type: "data_request_verification", payload_json: { locale: "tr", tokenKeyId: "fixture-key" } };
    const token = deriveDataRequestToken(queued.aggregate_id, "person@example.invalid", "fixture-only-secret-with-at-least-32-characters");
    const request = {
      email: "person@example.invalid", request_type: "access", verification_state: "pending",
      verification_token_hash: hashDataRequestToken(token), verification_token_key_id: "fixture-key",
      verification_queue_expires_at: new Date("2027-01-01T00:00:00Z"),
    };
    const slow = (step: Step): Step => ({ ...step, wait: async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 900));
      return { rows: step.rows ?? [], rowCount: step.rowCount ?? step.rows?.length ?? 0 };
    } });
    const s = script([
      counts(1).map(slow), [
        { sql: "BEGIN" }, { sql: CLAIM, rows: [queued] },
        { sql: /^SELECT email, request_type, verification_state, verification_token_hash,/, rows: [request] },
        ...MARK_COUNTED, { sql: UNCERTAIN_COUNTED, rowCount: 1 }, { sql: "COMMIT" },
      ].map(slow), counts(1).map(slow),
    ], 900);
    let signal: AbortSignal | undefined;
    const t = transport(async (_message, options) => {
      signal = options?.signal;
      await new Promise<void>((resolve) => setTimeout(resolve, 9_999));
    });
    let finishedAt = Infinity;
    const run = drainOutbox(s.pool, t).then((result) => { finishedAt = performance.now(); return result; });
    await vi.advanceTimersByTimeAsync(DRAIN_TIME_BUDGET_MS);
    expect(await run).toMatchObject({ delivered: 0, failed: 1, uncertain: 1, aborted: true, remaining: 1 });
    expect(signal?.aborted).toBe(true);
    expect(finishedAt).toBeLessThanOrEqual(DRAIN_TIME_BUDGET_MS);
    expect(s.clients[1].release).toHaveBeenCalledExactlyOnceWith(undefined);
    expect(t.send).toHaveBeenCalledOnce(); s.consumed();
  });

  it("reports an accepted send followed by a zero-row verification update as uncertain", async () => {
    const queued = { ...row(1), event_type: "data_request_verification", payload_json: { locale: "tr", tokenKeyId: "fixture-key" } };
    const token = deriveDataRequestToken(queued.aggregate_id, "person@example.invalid", "fixture-only-secret-with-at-least-32-characters");
    const s = script([counts(1), [
      { sql: "BEGIN" }, { sql: CLAIM, rows: [queued] },
      { sql: /^SELECT email, request_type, verification_state, verification_token_hash,/, rows: [{
        email: "person@example.invalid", request_type: "access", verification_state: "pending",
        verification_token_hash: hashDataRequestToken(token), verification_token_key_id: "fixture-key",
        verification_queue_expires_at: new Date("2027-01-01T00:00:00Z"),
      }] }, ...MARK_COUNTED, { sql: /^UPDATE data_requests SET verification_sent_at = /, rowCount: 0 }, { sql: "ROLLBACK" },
    ], counts(1)]);
    const t = transport(async () => {});
    expect(await drainOutbox(s.pool, t)).toMatchObject({ delivered: 0, failed: 0, uncertain: 1, aborted: true, remaining: 1 });
    expect(t.send).toHaveBeenCalledOnce(); s.consumed();
  });

  it("bounds a COMMIT that never answers and destroys the client without queuing rollback", async () => {
    const late = deferred<{ rows: Record<string, unknown>[]; rowCount: number }>();
    const s = script([counts(1), transaction(1, [{ sql: STAMP, rowCount: 1 }, { sql: "COMMIT", wait: () => late.promise }]), counts(1)]);
    const run = drainOutbox(s.pool, transport(async () => {})); await vi.advanceTimersByTimeAsync(DRAIN_DB_TIMEOUT_MS);
    const result = await run;
    expect(result).toMatchObject({ delivered: 0, uncertain: 1, aborted: true, remaining: 1 });
    expect(s.clients[1].release).toHaveBeenCalledWith(true); s.consumed();
    late.resolve({ rows: [], rowCount: 0 }); await vi.advanceTimersByTimeAsync(0); s.consumed();
  });

  it("bounds a stalled opening count and leaves unknown queue counts null", async () => {
    const late = deferred<{ rows: Record<string, unknown>[]; rowCount: number }>();
    const s = script([[{ sql: COUNT, wait: () => late.promise }]]);
    const t = transport(async () => {}); const run = drainOutbox(s.pool, t);
    await vi.advanceTimersByTimeAsync(DRAIN_DB_TIMEOUT_MS);
    expect(await run).toMatchObject({ delivered: 0, remaining: null, dead: null, aborted: true });
    expect(s.clients[0].release).toHaveBeenCalledWith(true); expect(t.send).not.toHaveBeenCalled(); s.consumed();
    late.resolve({ rows: [{ deliverable: 1, unaddressable: 0, dead: 0 }], rowCount: 1 });
    await vi.advanceTimersByTimeAsync(0); s.consumed();
  });

  it("gives back a late acquired client exactly once, unused, without starting any SQL", async () => {
    const acquired = deferred<ReturnType<typeof client>>(); const late = client([]);
    const pool = { connect: vi.fn(() => acquired.promise) } as unknown as Parameters<typeof drainOutbox>[0];
    const t = transport(async () => {}); const run = drainOutbox(pool, t);
    await vi.advanceTimersByTimeAsync(DRAIN_CONNECT_TIMEOUT_MS);
    expect(await run).toMatchObject({ aborted: true, connectFailed: true, remaining: null });
    acquired.resolve(late); await vi.advanceTimersByTimeAsync(0);
    expect(late.release).toHaveBeenCalledExactlyOnceWith(); expect(late.query).not.toHaveBeenCalled(); expect(t.send).not.toHaveBeenCalled();
  });

  it("does not resume a timed-out claim query after its late resolution", async () => {
    const late = deferred<{ rows: Record<string, unknown>[]; rowCount: number }>();
    const s = script([counts(1), [{ sql: "BEGIN" }, { sql: CLAIM, wait: () => late.promise }], counts(1)]);
    const t = transport(async () => {}); const run = drainOutbox(s.pool, t);
    await vi.advanceTimersByTimeAsync(DRAIN_DB_TIMEOUT_MS);
    expect(await run).toMatchObject({ aborted: true, delivered: 0, uncertain: 0 });
    expect(s.clients[1].release).toHaveBeenCalledWith(true);
    late.resolve({ rows: [row(1)], rowCount: 1 }); await vi.advanceTimersByTimeAsync(0);
    expect(t.send).not.toHaveBeenCalled(); s.consumed();
  });

  it("bounds rollback as well as the failed transaction", async () => {
    const s = script([counts(1), [{ sql: "BEGIN" }, { sql: CLAIM, error: new Error("query failed") }, { sql: "ROLLBACK", wait: () => new Promise(() => {}) }], counts(1)]);
    const run = drainOutbox(s.pool, transport(async () => {})); await vi.advanceTimersByTimeAsync(DRAIN_DB_TIMEOUT_MS);
    expect(await run).toMatchObject({ aborted: true, delivered: 0 });
    expect(s.clients[1].release).toHaveBeenCalledWith(true); s.consumed();
  });

  it("keeps completed counts when the final queue count times out", async () => {
    const s = script([counts(1), transaction(1), empty(), [{ sql: COUNT, wait: () => new Promise(() => {}) }]]);
    const run = drainOutbox(s.pool, transport(async () => {})); await vi.advanceTimersByTimeAsync(DRAIN_DB_TIMEOUT_MS);
    expect(await run).toMatchObject({ delivered: 1, remaining: null, dead: null, aborted: true }); s.consumed();
  });
});

describe("actual mail GET counter meaning with fixed local boundaries", () => {
  it("returns503 for blocked configured mail without calling a provider", async () => {
    vi.stubEnv("SENDGRID_TEMPLATE_LEAD_INTERNAL_ROUTE_TR", "");
    const s = script(leased(counts(0, 2), empty(), counts(0, 2))); boundary.pool = s.pool;
    const response = await GET(new Request("https://example.invalid/api/mail"));
    expect(response.status).toBe(503); expect(await response.json()).toMatchObject({ blocked: 2, delivered: 0 });
    expect(fetch).not.toHaveBeenCalled(); s.consumed();
  });
  it("returns503 for queued work waiting on an unconfigured provider", async () => {
    vi.stubEnv("SENDGRID_API_KEY", ""); const s = script(leased(counts(3))); boundary.pool = s.pool;
    const response = await GET(new Request("https://example.invalid/api/mail"));
    expect(response.status).toBe(503); expect(await response.json()).toMatchObject({ skipped: 3, delivered: 0, remaining: 3 }); s.consumed();
  });
  it("returns503 when the only trouble is a held row (YL-061c2)", async () => {
    const held = (): Step[] => [{ sql: COUNT, rows: [{ deliverable: 0, unaddressable: 0, dead: 0, held: 1 }] }];
    const s = script(leased(held(), empty(), held())); boundary.pool = s.pool;
    const response = await GET(new Request("https://example.invalid/api/mail"));
    expect(response.status).toBe(503); expect(await response.json()).toMatchObject({ held: 1, aborted: false }); s.consumed();
  });
  it("starts no send that a slow database would cut short: the row is left as it was", async () => {
    const slow = (step: Step): Step => ({ ...step, wait: async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 990));
      return { rows: step.rows ?? [], rowCount: step.rowCount ?? step.rows?.length ?? 0 };
    } });
    const s = script([counts(1).map(slow), [{ sql: "BEGIN" }, { sql: CLAIM, rows: [row(1)] },
      { sql: RECIPIENT, rows: [{ "?column?": 1 }] }, { sql: "COMMIT" }].map(slow), counts(1)], 990);
    const t = transport(async () => {});
    const run = drainOutbox(s.pool, t, undefined, performance.now() + DRAIN_TIME_BUDGET_MS - 2_500);
    await vi.advanceTimersByTimeAsync(DRAIN_TIME_BUDGET_MS);
    expect(await run).toMatchObject({ budgetExhausted: true, aborted: false, delivered: 0, uncertain: 0, remaining: 1 });
    expect(t.send).not.toHaveBeenCalled(); s.consumed();
  });
  it("answers200 busy, with no claim, when another drain holds the lease (YL-061b)", async () => {
    const s = script([[LEASE[0], { sql: TAKE, rows: [{ held: true, live: true }] }, LEASE[3]]]); boundary.pool = s.pool;
    const response = await GET(new Request("https://example.invalid/api/mail"));
    expect(response.status).toBe(200); expect(await response.json()).toMatchObject({ busy: true, delivered: 0, remaining: null }); s.consumed();
  });
  it("does not claim a drained queue from HTTP200 when another worker holds pending work", async () => {
    const s = script(leased(counts(1), empty(), counts(1))); boundary.pool = s.pool;
    const response = await GET(new Request("https://example.invalid/api/mail"));
    expect(response.status).toBe(200); expect(await response.json()).toMatchObject({ delivered: 0, remaining: 1 }); s.consumed();
  });
});
