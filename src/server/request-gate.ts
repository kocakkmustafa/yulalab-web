/**
 * Durable request counter for the write endpoints (WEB-059 P1).
 *
 * The in-memory limiter in rate-limit.ts is per serverless instance and resets
 * on every cold start. This module keeps the same kind of fixed-window counter
 * in Postgres (table `request_gate_buckets`, migration 0007), so the ceiling
 * holds across instances. It is a SECOND layer: the in-memory bucket stays in
 * front as a cheap pre-filter so obvious floods never reach the database.
 *
 * Privacy, by construction:
 *  - A row's key is HMAC-SHA256(scope, subject, UTC day). The raw IP is never
 *    stored, never put in a query that logs, and never in an error message.
 *  - The UTC day is part of the key, so the pseudonym changes every day and
 *    two days cannot be joined. Optionally a server secret
 *    (REQUEST_GATE_SECRET) keys the HMAC. Without it the key is only as strong
 *    as an unsalted daily hash — an IPv4 space is small enough to enumerate —
 *    so the secret is recommended once the form opens; it is optional because
 *    entering a secret is a founder step.
 *  - A row lives at most one window (<= 24 h here, <= 48 h by a CHECK in the
 *    table). Expired rows are swept opportunistically on the request path.
 *
 * Subjects are client IPs only. A per-e-mail counter was deliberately NOT
 * added: createLead documents that admission must not depend on address-only
 * history, because a 429 keyed on someone's address tells an anonymous caller
 * whether that address was recently used.
 *
 * Failure mode: if the counter cannot be read the gate throws
 * RequestGateUnavailableError and the route answers 503 (fail closed). The
 * write that follows needs the same database, so this loses nothing.
 */
import { createHmac } from "node:crypto";
import type { Pool } from "pg";

export type GateRule = {
  /** Stored in the row; lowercase letters, digits, underscore. */
  scope: string;
  limit: number;
  windowSeconds: number;
};

/** Hard cap the table enforces too (CHECK request_gate_lifetime). */
const MAX_WINDOW_SECONDS = 48 * 3600;

/** Draft limits from the WEB-059 design note (decision: Yönetim/Orchestration). */
export const GATE_RULES = {
  leadIpHour: { scope: "lead_ip_hour", limit: 5, windowSeconds: 3600 },
  leadIpDay: { scope: "lead_ip_day", limit: 12, windowSeconds: 86_400 },
  dataRequestIpHour: { scope: "dsr_ip_hour", limit: 5, windowSeconds: 3600 },
} as const satisfies Record<string, GateRule>;

const QUERY_TIMEOUT_MS = 1_000;
/** One request in this many also deletes expired rows. */
const SWEEP_ONE_IN = 20;
const SWEEP_BATCH = 20;

export class RequestGateUnavailableError extends Error {
  constructor() {
    super("request gate unavailable");
    this.name = "RequestGateUnavailableError";
  }
}

export type GateDecision =
  | { allowed: true }
  | { allowed: false; scope: string; retryAfterSeconds: number };

type Queryable = Pick<Pool, "query">;

/** Behaviour flag. Default off: the in-memory limiter alone, as before. */
export function requestGateEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env.REQUEST_GATE_ENABLED === "1";
}

function utcDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/** Hex digest identifying (scope, subject, day). Exported for tests. */
export function gateKey(
  scope: string,
  subject: string,
  now: Date,
  secret: string = process.env.REQUEST_GATE_SECRET ?? "",
): string {
  // Fields are joined with a separator no scope or UTC day contains, and the
  // subject is last, so (scope, subject) pairs cannot collide by shifting.
  return createHmac("sha256", `yulalab:request-gate:${secret}`)
    .update(`${scope}\u001f${utcDay(now)}\u001f${subject}`)
    .digest("hex");
}

const UPSERT = `
  INSERT INTO request_gate_buckets AS bucket (key, scope, window_start, hits, expires_at)
  VALUES ($1, $2, $3::timestamptz, 1, $3::timestamptz + $4::int * interval '1 second')
  ON CONFLICT (key) DO UPDATE SET
    hits = CASE WHEN bucket.expires_at <= $3::timestamptz THEN 1 ELSE bucket.hits + 1 END,
    window_start = CASE WHEN bucket.expires_at <= $3::timestamptz
                        THEN $3::timestamptz ELSE bucket.window_start END,
    expires_at = CASE WHEN bucket.expires_at <= $3::timestamptz
                      THEN $3::timestamptz + $4::int * interval '1 second'
                      ELSE bucket.expires_at END
  RETURNING hits, expires_at`;

const SWEEP = `
  DELETE FROM request_gate_buckets
   WHERE key IN (
     SELECT key FROM request_gate_buckets
      WHERE expires_at < $1::timestamptz
      ORDER BY expires_at
      LIMIT $2
      FOR UPDATE SKIP LOCKED
   )`;

async function withTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new RequestGateUnavailableError()), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Counts one request against every rule and says whether it may proceed.
 *
 * Each rule is ONE statement (upsert + RETURNING): the row lock serialises
 * concurrent requests, so N parallel requests yield exactly hits 1..N and the
 * (limit+1)th is refused with no advisory lock and one round trip.
 *
 * A refused request still increments its counter, so a client that keeps
 * hammering stays refused until the window closes instead of probing it.
 */
export async function consumeRequestGate(
  db: Queryable,
  subject: string,
  rules: readonly GateRule[],
  {
    now,
    random = Math.random,
    secret,
    timeoutMs = QUERY_TIMEOUT_MS,
  }: { now: Date; random?: () => number; secret?: string; timeoutMs?: number },
): Promise<GateDecision> {
  let decision: GateDecision = { allowed: true };
  try {
    for (const rule of rules) {
      if (rule.windowSeconds > MAX_WINDOW_SECONDS || rule.windowSeconds < 1) {
        throw new RangeError("request gate window out of range");
      }
      const result = await withTimeout(
        db.query<{ hits: number; expires_at: Date }>(UPSERT, [
          gateKey(rule.scope, subject, now, secret),
          rule.scope,
          now,
          rule.windowSeconds,
        ]),
        timeoutMs,
      );
      const row = result.rows[0];
      if (!row) throw new RequestGateUnavailableError();
      if (row.hits > rule.limit && decision.allowed) {
        decision = {
          allowed: false,
          scope: rule.scope,
          retryAfterSeconds: Math.max(
            1,
            Math.ceil((new Date(row.expires_at).getTime() - now.getTime()) / 1000),
          ),
        };
      }
    }
  } catch (error) {
    if (error instanceof RequestGateUnavailableError) throw error;
    // Shape only: the subject is an IP and must not reach a log line.
    throw new RequestGateUnavailableError();
  }

  if (random() * SWEEP_ONE_IN < 1) {
    // Best effort; a failed sweep must never fail the request.
    await withTimeout(db.query(SWEEP, [now, SWEEP_BATCH]), timeoutMs).catch(() => undefined);
  }
  return decision;
}

/** Test-only: delete every expired row now. */
export async function sweepExpiredRequestGates(db: Queryable, now: Date): Promise<number> {
  const result = await db.query(SWEEP, [now, 1_000]);
  return result.rowCount ?? 0;
}
