/**
 * Durable request counter for the write endpoints (WEB-059 P1).
 *
 * The in-memory limiter in rate-limit.ts is per serverless instance and resets
 * on every cold start. This module keeps the same kind of fixed-window counter
 * in Postgres (tables `request_gate_buckets` + `request_gate_salts`, migration
 * 0009), so the ceiling holds across instances. It is a SECOND layer: the
 * in-memory bucket stays in front as a cheap pre-filter so obvious floods
 * never reach the database.
 *
 * Privacy, by construction:
 *  - A row's key is HMAC-SHA256(salt, scope | UTC day | subject). The subject
 *    is a client IP (IPv6 reduced to its /64 and, for the wider day counts,
 *    to its /56 and /48). It is never stored, never put
 *    in a log line or an error message.
 *  - `salt` is 256 random bits the DATABASE makes once per UTC day
 *    (request_gate_salts) and deletes two days later. Nothing secret lives in
 *    source control or in an environment variable, and a key cannot be
 *    brute-forced from the (small) IPv4 space without the salt. Once the day's
 *    salt row is gone, old keys cannot be linked to an address by anyone.
 *  - A bucket row ENDS with its window or shortly after its UTC day (<= 24 h 15 min here, <= 48 h by a CHECK); the
 *    daily purge then deletes it (purge-request-gate.ts).
 *
 * Subjects are client IPs only. A per-e-mail counter was deliberately NOT
 * added: createLead documents that admission must not depend on address-only
 * history, because a 429 keyed on someone's address tells an anonymous caller
 * whether that address was recently used.
 *
 * Failure mode: if the counter or the salt cannot be read the gate throws
 * RequestGateUnavailableError and the route answers 503 (fail closed). The
 * write that follows needs the same database, so this loses nothing.
 *
 * Cost per request: one transaction (BEGIN + SET LOCAL statement_timeout,
 * one upsert for ALL rules, COMMIT) plus, on a cold instance, one salt read.
 * statement_timeout makes the SERVER cancel a stuck statement, and a client
 * that overruns the JS budget is destroyed rather than returned to the pool,
 * so a hung query cannot hold the instance's only connection.
 */
import { createHmac } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { checkSwitch } from "@/server/intake-switches";
import { ipCounterSubject, ipNetworkSubjects, trustedClientIp } from "@/server/rate-limit";

export type GateRule = {
  /** Stored in the row; lowercase letters, digits, underscore. */
  scope: string;
  limit: number;
  windowSeconds: number;
};

/** Hard cap the table enforces too (CHECK request_gate_lifetime). */
const MAX_WINDOW_SECONDS = 48 * 3600;
const SCOPE = /^[a-z][a-z0-9_]{0,31}$/;

/**
 * Draft limits from the WEB-059 design note (decision: Yönetim/Orchestration).
 *
 * Sizing (WEB-059 P4): the mail budget admits 40 leads a day (mail-admission.ts)
 * and a lead costs ONE job now that there is no receipt mail. A single source
 * must not be able to use that budget up: 5 a day per address is 12.5 % of it,
 * so at least eight distinct addresses are needed to exhaust it, while a real
 * person sends one or two. 3 an hour covers a correction after a validation
 * error and a retry. The shared "anonymous" bucket (no trusted address, see
 * below) gets 8 an hour and 15 a day, at most 37.5 % of the budget: bounded,
 * but never the whole of it. A shared NAT (an office, a campus) is the cost of
 * the per-address rule and is why every refusal carries the contact address.
 *
 * The *Anon* rules apply when the platform gives no client address a caller
 * cannot choose (trustedClientIp() === null). They are ONE shared bucket for
 * everyone we cannot tell apart, so they are looser than the per-IP rules —
 * three times the hourly allowance — yet still bounded: it is the floor that
 * stops "send no trusted address" from being a way around the counter, and
 * the price is that a flood from such callers can exhaust it for everyone.
 * That is the right side to fail on for a form that writes personal data;
 * the 429 carries the contact address so nobody is left without a way in.
 *
 * The *Home* and *Site* rules (YL-072b) are looser day counts for the /56 and
 * the /48 around an IPv6 address. One /64 is one network, but a customer is
 * given a /56 (256 of them) or a /48 (65,536), so the per-/64 rules alone let 24
 * networks of ONE customer use up the 120 leads of a day. The /48 is the largest
 * block one site normally gets, so it bounds every customer: a quarter of the
 * lead ceiling, 15 % of the data-request one. But a /48 can also be 256 homes or
 * many phones of one operator; the /56 count keeps one home at a third of it.
 * Each count only sees what the narrower ones let through (GateSubject.wider),
 * so one noisy network or home cannot shut its neighbours out alone.
 */
export const GATE_RULES = {
  leadIpHour: { scope: "lead_ip_hour", limit: 3, windowSeconds: 3600 },
  leadIpDay: { scope: "lead_ip_day", limit: 5, windowSeconds: 86_400 },
  dataRequestIpHour: { scope: "dsr_ip_hour", limit: 5, windowSeconds: 3600 },
  // WEB-059 P4b review Y-1: hourly 5 alone let ONE source file 120 requests a
  // day. WEB-125: 4 a day per source = the three request kinds a person files
  // for themselves (access, correction, deletion) plus one retry, and cuts a
  // single source to ~1.3 % of the 300/day storage ceiling (was 10, ~3 %).
  // 4 < 5, so the hourly rule above cannot refuse an admitted request any more;
  // it only matters if this ceiling is ever raised above the hourly one.
  dataRequestIpDay: { scope: "dsr_ip_day", limit: 4, windowSeconds: 86_400 },
  leadHomeDay: { scope: "lead_home_day", limit: 10, windowSeconds: 86_400 },
  leadSiteDay: { scope: "lead_site_day", limit: 30, windowSeconds: 86_400 },
  dataRequestHomeDay: { scope: "dsr_home_day", limit: 15, windowSeconds: 86_400 },
  dataRequestSiteDay: { scope: "dsr_site_day", limit: 45, windowSeconds: 86_400 },
  leadAnonHour: { scope: "lead_anon_hour", limit: 8, windowSeconds: 3600 },
  leadAnonDay: { scope: "lead_anon_day", limit: 15, windowSeconds: 86_400 },
  dataRequestAnonHour: { scope: "dsr_anon_hour", limit: 15, windowSeconds: 3600 },
  // The shared "anonymous" bucket: twice the hourly allowance, ONE bucket for
  // everyone we cannot tell apart (10 % of the storage ceiling).
  dataRequestAnonDay: { scope: "dsr_anon_day", limit: 30, windowSeconds: 86_400 },
} as const satisfies Record<string, GateRule>;

const ANONYMOUS_SUBJECT = "anonymous";
const DEFAULT_TIMEOUT_MS = 1_000;
const MAX_TIMEOUT_MS = 60_000;

export class RequestGateUnavailableError extends Error {
  constructor() {
    super("request gate unavailable");
    this.name = "RequestGateUnavailableError";
  }
}

export type GateDecision =
  | { allowed: true }
  | { allowed: false; scope: string; retryAfterSeconds: number };

type Queryable = Pick<Pool, "connect">;

/**
 * Behaviour flag. Default off: the in-memory limiter alone, as before. An
 * invalid value has already closed the forms (leadsEnabled()); should a caller
 * skip that, it counts as on, never as "no check".
 */
export function requestGateEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return checkSwitch("REQUEST_GATE_ENABLED", env) !== "off";
}

type GateCount = { subject: string; rules: readonly GateRule[] };
export type GateSubject = GateCount & {
  trusted: boolean;
  /** To be counted in this order, each AFTER the one before let the request through; empty for IPv4 and without a trusted address. */
  wider: readonly GateCount[];
};

/** Which subject and which rules apply to this request. */
export function gateFor(
  kind: "lead" | "dataRequest",
  headers: Headers,
  env: Record<string, string | undefined> = process.env,
): GateSubject {
  const ip = trustedClientIp(headers, env);
  const subject = ip ? ipCounterSubject(ip) : null;
  if (ip && subject) {
    const network = ipNetworkSubjects(ip);
    return {
      subject,
      trusted: true,
      rules: kind === "lead" ? [GATE_RULES.leadIpHour, GATE_RULES.leadIpDay] : [GATE_RULES.dataRequestIpHour, GATE_RULES.dataRequestIpDay],
      wider: network
        ? [
            { subject: network.home, rules: [kind === "lead" ? GATE_RULES.leadHomeDay : GATE_RULES.dataRequestHomeDay] },
            { subject: network.site, rules: [kind === "lead" ? GATE_RULES.leadSiteDay : GATE_RULES.dataRequestSiteDay] },
          ]
        : [],
    };
  }
  return {
    subject: ANONYMOUS_SUBJECT,
    trusted: false,
    rules: kind === "lead" ? [GATE_RULES.leadAnonHour, GATE_RULES.leadAnonDay] : [GATE_RULES.dataRequestAnonHour, GATE_RULES.dataRequestAnonDay],
    wider: [],
  };
}

function utcDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/** Hex digest identifying (scope, day, subject) under that day's salt. */
export function gateKey(scope: string, subject: string, now: Date, salt: Buffer): string {
  return createHmac("sha256", salt)
    .update(`${scope}\u001f${utcDay(now)}\u001f${subject}`)
    .digest("hex");
}

// One entry per instance: the salt of the UTC day it last served. A salt row is
// immutable for its day, so a cache hit cannot disagree with the database.
let saltCache: { day: string; salt: Buffer } | null = null;

/** Test-only. */
export function resetRequestGateCache(): void {
  saltCache = null;
}

const SALT_UPSERT = `
  WITH made AS (
    INSERT INTO request_gate_salts (day, salt)
    VALUES ($1::date, decode(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 'hex'))
    ON CONFLICT (day) DO NOTHING
    RETURNING salt
  )
  SELECT salt FROM made
  UNION ALL
  SELECT salt FROM request_gate_salts WHERE day = $1::date
  LIMIT 1`;
const SALT_READ = "SELECT salt FROM request_gate_salts WHERE day = $1::date";

/**
 * The day's salt, from the cache or from the database. It does NOT fill the
 * cache: the INSERT that may have created the row is inside the caller's
 * transaction, so remembering it before COMMIT would let an instance keep a
 * salt the rollback erased — and two instances then count one client under
 * two keys. The caller caches after COMMIT.
 */
async function saltFor(client: PoolClient, now: Date): Promise<Buffer> {
  const day = utcDay(now);
  if (saltCache?.day === day) return saltCache.salt;
  let result = await client.query<{ salt: Buffer }>(SALT_UPSERT, [day]);
  // A concurrent first request of the day wins the INSERT; this statement's
  // snapshot predates its commit, so it saw neither row. A new statement does.
  if (!result.rows[0]) result = await client.query<{ salt: Buffer }>(SALT_READ, [day]);
  const salt = result.rows[0]?.salt;
  if (!Buffer.isBuffer(salt) || salt.length !== 32) throw new RequestGateUnavailableError();
  return salt;
}

/**
 * A row ends with its window, at the latest 15 minutes after the UTC day of its key (YL-061f). Nobody uses the key after
 * that day, a web server that is 15 minutes behind included, so the end changes no limit. It matters for deletion: a
 * 24-hour count would otherwise wait for the second daily purge and live longer than the 48 hours we promise.
 */
const UPSERT = `
  INSERT INTO request_gate_buckets AS bucket (key, scope, window_start, hits, expires_at)
  SELECT r.key, r.scope, $4::timestamptz, 1,
         least($4::timestamptz + r.window_seconds * interval '1 second',
               (date_trunc('day', $4::timestamptz AT TIME ZONE 'UTC') + interval '1 day 15 minutes') AT TIME ZONE 'UTC')
    FROM unnest($1::text[], $2::text[], $3::int[]) AS r(key, scope, window_seconds)
   ORDER BY r.key
  ON CONFLICT (key) DO UPDATE SET
    hits = CASE WHEN bucket.expires_at <= $4::timestamptz THEN 1 ELSE bucket.hits + 1 END,
    window_start = CASE WHEN bucket.expires_at <= $4::timestamptz
                        THEN $4::timestamptz ELSE bucket.window_start END,
    expires_at = CASE WHEN bucket.expires_at <= $4::timestamptz
                      THEN $4::timestamptz + (excluded.expires_at - excluded.window_start)
                      ELSE bucket.expires_at END
  RETURNING bucket.scope, bucket.hits, bucket.expires_at`;

/**
 * Literal-built on purpose: a simple-protocol multi-statement query is ONE
 * implicit transaction, so SET LOCAL covers the deletes, and it costs one
 * round trip. Every interpolated value is a number or a Date.toISOString().
 */
function sweepSql(now: Date, bucketLimit: number, timeoutMs: number): string {
  const instant = now.toISOString();
  const day = instant.slice(0, 10);
  return (
    `SET LOCAL statement_timeout = ${timeoutMs}; ` +
    `DELETE FROM request_gate_buckets WHERE key IN (` +
    `SELECT key FROM request_gate_buckets WHERE expires_at < '${instant}'::timestamptz ` +
    `ORDER BY expires_at LIMIT ${bucketLimit} FOR UPDATE SKIP LOCKED); ` +
    `DELETE FROM request_gate_salts WHERE day < '${day}'::date - 1`
  );
}

type Held = { client?: PoolClient; released: boolean; timedOut: boolean };

function release(held: Held, destroy: boolean): void {
  if (!held.client || held.released) return;
  held.released = true;
  held.client.release(destroy);
}

/**
 * Counts one request against every rule and says whether it may proceed.
 *
 * All rules go in ONE statement (upsert + RETURNING): the row lock serialises
 * concurrent requests, so N parallel requests yield exactly hits 1..N and the
 * (limit+1)th is refused with no advisory lock. Rows are locked in key order,
 * so two requests can never deadlock on the same pair.
 *
 * A refused request still increments its counters, so a client that keeps
 * hammering stays refused until the window closes instead of probing it.
 *
 * Retention: every request that OPENS a window (hits === 1) also deletes up to
 * twice as many expired rows, so the table cannot grow while traffic flows; on
 * a quiet site the daily purge does it (purge-request-gate.ts), so the flag
 * stays off until that purge runs.
 */
export async function consumeRequestGate(
  db: Queryable,
  subject: string,
  rules: readonly GateRule[],
  { now, timeoutMs = DEFAULT_TIMEOUT_MS }: { now: Date; timeoutMs?: number },
): Promise<GateDecision> {
  const scopes = new Set(rules.map((r) => r.scope));
  if (
    rules.length === 0 ||
    scopes.size !== rules.length ||
    !Number.isFinite(now.getTime()) ||
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > MAX_TIMEOUT_MS ||
    rules.some(
      (r) =>
        !SCOPE.test(r.scope) ||
        !Number.isInteger(r.limit) ||
        r.limit < 1 ||
        !Number.isInteger(r.windowSeconds) ||
        r.windowSeconds < 1 ||
        r.windowSeconds > MAX_WINDOW_SECONDS,
    )
  ) {
    throw new RequestGateUnavailableError();
  }

  const held: Held = { released: false, timedOut: false };
  let timer: NodeJS.Timeout | undefined;
  const work = (async (): Promise<GateDecision> => {
    const client = await db.connect();
    held.client = client;
    // Connected after the budget ran out: nobody is waiting, drop it.
    if (held.timedOut) {
      release(held, true);
      throw new RequestGateUnavailableError();
    }
    await client.query(`BEGIN; SET LOCAL statement_timeout = ${timeoutMs}`);
    const salt = await saltFor(client, now);
    const result = await client.query<{ scope: string; hits: number; expires_at: Date }>(UPSERT, [
      rules.map((r) => gateKey(r.scope, subject, now, salt)),
      rules.map((r) => r.scope),
      rules.map((r) => r.windowSeconds),
      now,
    ]);
    await client.query("COMMIT");
    // Only now is the salt row durable, so only now may this instance keep it.
    saltCache = { day: utcDay(now), salt };
    const byScope = new Map(result.rows.map((row) => [row.scope, row]));

    let refused = false;
    let refusedScope = "";
    let longestWait = 0;
    let opened = 0;
    for (const rule of rules) {
      const row = byScope.get(rule.scope);
      if (!row) throw new RequestGateUnavailableError();
      if (row.hits === 1) opened += 1;
      if (row.hits > rule.limit) {
        // The key changes at 00:00 UTC, so the wait ends there at the latest.
        const untilWindowEnd = (new Date(row.expires_at).getTime() - now.getTime()) / 1000;
        const nextMidnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
        const wait = Math.max(1, Math.ceil(Math.min(untilWindowEnd, (nextMidnight - now.getTime()) / 1000)));
        // An exceeded rule whose wait cannot be computed (an unreadable expiry)
        // must never turn into "allowed": fail closed like every other gate fault.
        if (!Number.isFinite(wait)) throw new RequestGateUnavailableError();
        refused = true;
        // WEB-125: every exceeded rule refuses, so the caller must wait for the
        // LONGEST of them, and the scope reported is the rule that sets that wait
        // (on a tie the first exceeded rule). Taking only the first (the hourly
        // one) would tell a source the day rule still refuses to retry in an hour.
        if (wait > longestWait) {
          longestWait = wait;
          refusedScope = rule.scope;
        }
      }
    }
    if (opened > 0) {
      // Best effort: the decision is already committed and must not be lost.
      await client.query(sweepSql(now, opened * 2, timeoutMs)).catch(() => undefined);
    }
    const decision: GateDecision = refused
      ? { allowed: false, scope: refusedScope, retryAfterSeconds: longestWait }
      : { allowed: true };
    return decision;
  })();

  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        // The server cancels at timeoutMs (statement_timeout); this is the
        // backstop for a stuck connect or network, a little later.
        timer = setTimeout(() => {
          held.timedOut = true;
          release(held, true);
          reject(new RequestGateUnavailableError());
        }, timeoutMs + 250);
      }),
    ]);
  } catch (error) {
    // Any failure: destroy the connection rather than return a possibly
    // mid-transaction or hung one to a pool that holds exactly one.
    release(held, true);
    // Shape only: the subject is an IP and must not reach a log line.
    if (error instanceof RequestGateUnavailableError) throw error;
    throw new RequestGateUnavailableError();
  } finally {
    if (timer) clearTimeout(timer);
    work.catch(() => undefined);
    release(held, false);
  }
}
