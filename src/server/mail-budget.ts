import type { PoolClient, QueryResult, QueryResultRow } from "pg";

/**
 * Time budgets and bounded database access of the outbox drain (WEB-069
 * slice 2: moved out of mail.ts unchanged). Standalone: it imports nothing
 * from the other mail modules.
 */

/** How long one send may take before it is treated as a failure. */
export const SEND_TIMEOUT_MS = 10_000;

/** Drain size is independent from the daily/pending admission budget. */
export const DRAIN_BATCH_LIMIT = 10;
/** Application guard, not proof of a particular provider's runtime limit. */
export const DRAIN_TIME_BUDGET_MS = 20_000;
export const DRAIN_DB_TIMEOUT_MS = 1_000;
/**
 * YL-110: how long the run waits for a connection, apart from its statements. Nobody waits in front of a mail run. It is
 * part of the 20 s above, so the sum stays: at most 20 s with connecting + 2 s to give the lease back + 1 s to
 * close the connection on the Worker = 23 s, and the timers that call the run give up after 25 s.
 */
export const DRAIN_CONNECT_TIMEOUT_MS = 5_000;
export const DRAIN_TAIL_RESERVE_MS = 2_000;
/** A send that would get less than this is not started: cut short, it would only leave a held row (YL-061c2). */
export const MIN_SEND_MS = 5_000;
export const MIN_ROW_BUDGET_MS = SEND_TIMEOUT_MS + 3 * DRAIN_DB_TIMEOUT_MS;

export class MailDrainTimeoutError extends Error {
  constructor(readonly stage: "connect" | "query" | "send") {
    super(`mail ${stage} deadline exceeded`);
    this.name = "MailDrainTimeoutError";
  }
}

export type Queryable = {
  query<R extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]): Promise<QueryResult<R>>;
};

/** Race one operation only: its late settlement cannot resume row processing. */
export async function withinBudget<T>(
  operation: () => Promise<T>,
  deadline: number,
  limitMs: number,
  stage: "connect" | "query" | "send",
  onTimeout: () => void,
): Promise<T> {
  const remaining = Math.min(limitMs, deadline - performance.now());
  if (remaining <= 0) throw new MailDrainTimeoutError(stage);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<T>((resolve, reject) => {
      timer = setTimeout(() => {
        onTimeout();
        reject(new MailDrainTimeoutError(stage));
      }, remaining);
      // Both handlers remain attached after timeout, consuming late rejection
      // without allowing it to start a send, stamp, or another SQL statement.
      Promise.resolve().then(operation).then(resolve, reject);
    });
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Anything that hands out one connection: a Pool, or a test's stand-in for a pooler. */
export type ClientSource = { connect(): Promise<PoolClient> };

const connectFailures = new WeakSet<object>();
/** True for an error of `acquireClient`: no connection came, so no statement of this step was sent. */
export const isConnectFailure = (error: unknown): boolean =>
  typeof error === "object" && error !== null && connectFailures.has(error);

export async function acquireClient(
  pool: ClientSource, deadline: number, limitMs = DRAIN_CONNECT_TIMEOUT_MS,
): Promise<PoolClient> {
  let abandoned = false;
  return withinBudget(async () => {
    const client = await pool.connect();
    if (abandoned || performance.now() >= deadline) {
      client.release(); // No statement was sent yet, so it serves the next step (YL-110).
      throw new MailDrainTimeoutError("connect");
    }
    return client;
  }, deadline, limitMs, "connect", () => { abandoned = true; }).catch((error: unknown) => {
    if (typeof error === "object" && error !== null) connectFailures.add(error);
    throw error;
  });
}

export function boundedQueries(db: PoolClient, deadline: number, onTimeout: () => void): Queryable {
  return {
    query<R extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]) {
      return withinBudget(() => db.query<R>(text, values), deadline, DRAIN_DB_TIMEOUT_MS, "query", onTimeout);
    },
  };
}
