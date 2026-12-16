import { describe, expect, it, vi } from "vitest";
import {
  admitDataRequest,
  admitLead,
  DATA_REQUEST_DAILY_ROW_CAP,
  DATA_REQUEST_DEFERRED_QUEUE_CAP,
  DATA_REQUEST_MAIL_LIMIT,
  LEAD_DAILY_ROW_CAP,
  LEAD_INSTANT_LIMIT,
  lockMailAdmission,
  OUTBOX_MAX_ATTEMPTS,
  raiseAlert,
  StorageCapExceededError,
} from "@/server/mail-admission";

const NOW = new Date("2026-12-15T12:00:00Z");

/** A fake client: the first query answers with `rows`, later ones (alerts) with nothing. */
function db(rows: unknown[]) {
  const query = vi.fn(async (sql: string, _values?: unknown[]) => {
    if (sql.includes("INSERT INTO event_outbox")) return { rows: [], rowCount: 1 };
    return { rows, rowCount: rows.length };
  });
  return { query: query as never, calls: query };
}
const alerts = (calls: ReturnType<typeof vi.fn>) =>
  calls.mock.calls.filter(([sql]) => String(sql).includes("INSERT INTO event_outbox")).length;

describe("budget constants", () => {
  it("keeps the two buckets inside the 100-mail ceiling", () => {
    expect(LEAD_INSTANT_LIMIT).toBe(39);
    expect(DATA_REQUEST_MAIL_LIMIT).toBe(60);
    expect(LEAD_INSTANT_LIMIT + 1 + DATA_REQUEST_MAIL_LIMIT).toBe(100);
  });
});

describe("lockMailAdmission / raiseAlert", () => {
  it("takes the global advisory lock", async () => {
    const { query, calls } = db([]);
    await lockMailAdmission({ query });
    expect(calls).toHaveBeenCalledWith(expect.stringContaining("pg_advisory_xact_lock"), [
      "yulalab:mail-admission:global",
    ]);
  });

  it("writes one deferred+alert row, counting only still-sendable alerts", async () => {
    const { query, calls } = db([]);
    await raiseAlert({ query }, NOW);
    const [sql, values] = calls.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain("WHERE NOT EXISTS");
    expect(values[0]).toBe(NOW);
    expect(JSON.parse(values[1] as string)).toEqual({ deferred: true, alert: true });
    expect(values[2]).toBe(OUTBOX_MAX_ATTEMPTS);
  });
});

describe("admitLead", () => {
  const usage = (over: Partial<Record<"leads_window" | "instant_window" | "pending_instant", number>> = {}) => [
    { leads_window: 0, instant_window: 0, pending_instant: 0, ...over },
  ];

  it("is instant while both counters leave room", async () => {
    const { query } = db(usage({ instant_window: LEAD_INSTANT_LIMIT - 1, pending_instant: LEAD_INSTANT_LIMIT - 1 }));
    await expect(admitLead({ query }, NOW)).resolves.toBe("instant");
  });

  it("defers (never refuses) when the instant window is full", async () => {
    const { query, calls } = db(usage({ instant_window: LEAD_INSTANT_LIMIT }));
    await expect(admitLead({ query }, NOW)).resolves.toBe("deferred");
    expect(alerts(calls)).toBe(0);
  });

  it("defers when too many instant notes are still unsent", async () => {
    const { query } = db(usage({ pending_instant: LEAD_INSTANT_LIMIT }));
    await expect(admitLead({ query }, NOW)).resolves.toBe("deferred");
  });

  it("refuses at the storage ceiling, raising an alert first", async () => {
    const { query, calls } = db(usage({ leads_window: LEAD_DAILY_ROW_CAP }));
    await expect(admitLead({ query }, NOW)).rejects.toBeInstanceOf(StorageCapExceededError);
    expect(alerts(calls)).toBe(1);
  });

  it("still admits the last lead under the ceiling", async () => {
    const { query } = db(usage({ leads_window: LEAD_DAILY_ROW_CAP - 1 }));
    await expect(admitLead({ query }, NOW)).resolves.toBe("instant");
  });

  it("refuses to guess when the counts are missing", async () => {
    const { query } = db([]);
    await expect(admitLead({ query }, NOW)).rejects.toThrow("lead admission counts are unavailable");
  });

  it("carries the kind on the cap error", () => {
    const error = new StorageCapExceededError("lead");
    expect(error.kind).toBe("lead");
    expect(error.name).toBe("StorageCapExceededError");
    expect(error.message).toBe("lead daily storage ceiling reached");
  });
});

describe("admitDataRequest", () => {
  const usage = (
    over: Partial<Record<"requests_window" | "pending_request" | "waiting_deferred" | "dead_requests", number>> = {},
  ) => [{ requests_window: 0, pending_request: 0, waiting_deferred: 0, dead_requests: 0, ...over }];

  it("is instant with room and nothing waiting, without an alert", async () => {
    const { query, calls } = db(usage());
    await expect(admitDataRequest({ query }, NOW)).resolves.toBe("instant");
    expect(alerts(calls)).toBe(0);
  });

  it("admits the last request that fits the mail bucket", async () => {
    const { query } = db(usage({ requests_window: DATA_REQUEST_MAIL_LIMIT - 1, pending_request: DATA_REQUEST_MAIL_LIMIT - 1 }));
    await expect(admitDataRequest({ query }, NOW)).resolves.toBe("instant");
  });

  it("defers with an alert when the mail bucket is full", async () => {
    const { query, calls } = db(usage({ requests_window: DATA_REQUEST_MAIL_LIMIT }));
    await expect(admitDataRequest({ query }, NOW)).resolves.toBe("deferred");
    expect(alerts(calls)).toBe(1);
  });

  it("defers when too many verification mails are unsent", async () => {
    const { query } = db(usage({ pending_request: DATA_REQUEST_MAIL_LIMIT }));
    await expect(admitDataRequest({ query }, NOW)).resolves.toBe("deferred");
  });

  it("never lets a later request overtake an older deferred one", async () => {
    const { query } = db(usage({ waiting_deferred: 1 }));
    await expect(admitDataRequest({ query }, NOW)).resolves.toBe("deferred");
  });

  it("refuses once the deferred queue is at its cap", async () => {
    const full = db(usage({ waiting_deferred: DATA_REQUEST_DEFERRED_QUEUE_CAP }));
    await expect(admitDataRequest({ query: full.query }, NOW)).resolves.toBe("refused");
    expect(alerts(full.calls)).toBe(1);
    const room = db(usage({ waiting_deferred: DATA_REQUEST_DEFERRED_QUEUE_CAP - 1 }));
    await expect(admitDataRequest({ query: room.query }, NOW)).resolves.toBe("deferred");
  });

  it("refuses at the daily row ceiling with an alert", async () => {
    const { query, calls } = db(usage({ requests_window: DATA_REQUEST_DAILY_ROW_CAP }));
    await expect(admitDataRequest({ query }, NOW)).resolves.toBe("refused");
    expect(alerts(calls)).toBe(1);
  });

  it("raises an alert for dead requests even when the answer is instant", async () => {
    const { query, calls } = db(usage({ dead_requests: 2 }));
    await expect(admitDataRequest({ query }, NOW)).resolves.toBe("instant");
    expect(alerts(calls)).toBe(1);
  });

  it("refuses to guess when the counts are missing", async () => {
    const { query } = db([]);
    await expect(admitDataRequest({ query }, NOW)).rejects.toThrow("data request admission counts are unavailable");
  });
});
