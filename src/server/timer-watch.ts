/**
 * What the site makes of the daily answers about GitHub's timers (YL-030, YL-055; docs/operations/job-alarms.md).
 *
 * The mail timer Worker asks GitHub and only passes on what it read; limits, memory and words are here. No table of its
 * own: a mail is a `lead_internal_route` row of the queue without a lead behind it, like the alert of mail-admission.ts,
 * and a day without an answer is one row in `request_gate_buckets`, which ends by itself.
 */
import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { lockMailAdmission, OUTBOX_MAX_ATTEMPTS } from "@/server/mail-admission";
import { TIMER_NAMES, type TimerName, type TimerNote, utcTime, WATCHED_TIMERS } from "@/server/timer-note";

const HOUR = 3_600_000;
/** A timed run older than this means that the timer stands still. Exactly this old is still fine. */
export const STOPPED_AFTER_MS = 24 * HOUR;
/** A timer that was just switched on may not have run yet. */
export const START_MS = 48 * HOUR;
/** On this day in a row without an answer, and then again after as many, a mail goes out. */
export const SILENT_DAYS = 3;
/** GitHub's clock and ours. A run further in the future is no usable answer. */
const CLOCK_MS = 15 * 60_000;

export type TimerAnswer = Readonly<{ kind: "run"; at: string } | { kind: "none" } | { kind: "unusable" }>;
export type TimerAnswers = Readonly<Record<TimerName, TimerAnswer>>;
/** One fixed word per timer; the Worker writes it into its log. */
export type TimerWord =
  | "fine" | "not_on_yet" | "starting"
  /** GitHub starts it, but this release of the site does not know it as on: a stop would raise no mail. */
  | "runs_unwatched"
  /** No usable answer from GitHub; counted, no mail today. */
  | "no_answer"
  | "mail_queued"
  /** A mail about this timer was queued today, or an earlier one still waits. */
  | "mail_was_queued";

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function readAnswer(value: unknown): TimerAnswer | null {
  if (!isRecord(value)) return null;
  const keys = Object.keys(value).length;
  if (value.kind === "run") return keys === 2 && typeof value.at === "string" && utcTime(value.at) ? { kind: "run", at: value.at } : null;
  return keys === 1 && (value.kind === "none" || value.kind === "unusable") ? { kind: value.kind } : null;
}

/** Exactly one answer for every timer, or nothing. */
export function parseTimerAnswers(json: unknown): TimerAnswers | null {
  if (!isRecord(json) || Object.keys(json).length !== TIMER_NAMES.length) return null;
  const [heartbeat, backupWatch] = [readAnswer(json.heartbeat), readAnswer(json.backupWatch)];
  return heartbeat && backupWatch ? { heartbeat, backupWatch } : null;
}

export type TimerState = Readonly<{ state: "fine" | "not_on_yet" | "runs_unwatched" | "starting" | "no_answer" } | { state: "stopped"; lastRun: string | null }>;

export function judgeTimer(answer: TimerAnswer, startsOn: string | null, now: Date): TimerState {
  const age = answer.kind === "run" ? now.getTime() - Date.parse(answer.at) : null;
  if (startsOn === null) return { state: age !== null && age <= STOPPED_AFTER_MS ? "runs_unwatched" : "not_on_yet" };
  if (answer.kind === "unusable") return { state: "no_answer" };
  if (age !== null) {
    if (age < -CLOCK_MS) return { state: "no_answer" };
    if (age <= STOPPED_AFTER_MS) return { state: "fine" };
  }
  if (now.getTime() - Date.parse(startsOn) < START_MS) return { state: "starting" };
  return { state: "stopped", lastRun: answer.kind === "run" ? answer.at : null };
}

const DAY = (time: string) => `(${time} AT TIME ZONE 'Europe/Istanbul')::date`;

/**
 * The place of this day in a row of three days without an answer (1, 2, 3, then 1 again), or `null` when the day is
 * already counted. One row a day: a counter of this table may neither live longer than 48 hours nor be prolonged
 * (migrations 0009, 0020), so a new day takes over from the row of the day before. A day with an answer leaves none.
 */
async function countSilentDay(db: PoolClient, timer: TimerName, now: Date): Promise<number | null> {
  const { rows: [{ today, yesterday }] } = await db.query<{ today: string; yesterday: string }>(
    `SELECT ${DAY("$1::timestamptz")}::text AS today, (${DAY("$1::timestamptz")} - 1)::text AS yesterday`, [now]);
  const key = (day: string) => createHash("sha256").update(`timer-silent-day\u001f${timer}\u001f${day}`).digest("hex");
  const added = await db.query(
    `INSERT INTO request_gate_buckets (key, scope, window_start, hits, expires_at)
     VALUES ($1, 'timer_silent_day', $2::timestamptz, 1, $2::timestamptz + interval '48 hours')
     ON CONFLICT (key) DO NOTHING`, [key(today), now]);
  if (!added.rowCount) return null;
  const before = (await db.query<{ hits: number }>("SELECT hits FROM request_gate_buckets WHERE key = $1", [key(yesterday)])).rows[0]?.hits ?? 0;
  const place = (before % SILENT_DAYS) + 1;
  // The form role may raise a count by one only.
  for (let hits = 1; hits < place; hits += 1) await db.query("UPDATE request_gate_buckets SET hits = hits + 1 WHERE key = $1", [key(today)]);
  return place;
}

/** At most one mail a day for each timer, and none while an earlier one can still leave. */
async function queueNote(db: PoolClient, note: TimerNote, now: Date): Promise<TimerWord> {
  const { rowCount } = await db.query(
    `INSERT INTO event_outbox (event_type, aggregate_id, payload_json, created_at)
     SELECT 'lead_internal_route', gen_random_uuid(), $2::jsonb, $1::timestamptz
      WHERE NOT EXISTS (
        SELECT 1 FROM event_outbox
         WHERE event_type = 'lead_internal_route' AND payload_json->>'timer' = $3
           AND (${DAY("created_at")} = ${DAY("$1::timestamptz")}
             OR (delivered_at IS NULL AND attempts < $4 AND to_jsonb(event_outbox)->>'send_started_at' IS NULL)))`,
    [now, JSON.stringify(note), note.timer, OUTBOX_MAX_ATTEMPTS]);
  return rowCount ? "mail_queued" : "mail_was_queued";
}

export async function recordTimerAnswers(
  pool: Pick<Pool, "connect">, answers: TimerAnswers, now: Date,
  watched: Readonly<Record<TimerName, Readonly<{ startsOn: string | null }>>> = WATCHED_TIMERS,
): Promise<Record<TimerName, TimerWord>> {
  const checked = `${now.toISOString().slice(0, 19)}Z`;
  const words = {} as Record<TimerName, TimerWord>;
  const db = await pool.connect();
  let broken = false;
  try {
    await db.query("BEGIN; SET LOCAL lock_timeout = '5s'; SET LOCAL statement_timeout = '5s'");
    // The lock of everything that adds to the queue; it also keeps two calls of this function apart.
    await lockMailAdmission(db);
    for (const timer of TIMER_NAMES) {
      const found = judgeTimer(answers[timer], watched[timer].startsOn, now);
      if (found.state === "stopped") {
        words[timer] = await queueNote(db, { timer, trouble: "stopped", lastRun: found.lastRun, checked }, now);
      } else if (found.state === "no_answer") {
        const day = await countSilentDay(db, timer, now);
        words[timer] = day === SILENT_DAYS
          ? await queueNote(db, { timer, trouble: "no_answer", lastRun: null, checked }, now)
          : "no_answer";
      } else {
        words[timer] = found.state;
      }
    }
    await db.query("COMMIT");
    return words;
  } catch (error) {
    await db.query("ROLLBACK").catch(() => { broken = true; });
    throw error;
  } finally {
    db.release(broken);
  }
}
