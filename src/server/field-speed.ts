/**
 * YL-103: the server half of the anonymous speed measurement. docs/operations/field-speed.md.
 *
 * Only counters are kept: "this week, this kind of page and device, LCP up to 1200 ms: 7 times". There is no row per
 * visit, and of one page load ONE value is counted, so no two counters come from the same page load, however few there are.
 */
import { randomInt } from "node:crypto";
import type { Pool } from "pg";
import { FIELD_DEVICES, FIELD_METRICS, FIELD_PAGES, type FieldMetric, type FieldPage } from "@/lib/field-speed";

type Device = (typeof FIELD_DEVICES)[number];
const METRICS = Object.keys(FIELD_METRICS) as FieldMetric[];
export type FieldSpeed = { release: string; device: Device; page: FieldPage; values: Partial<Record<FieldMetric, number>> };

const FIELDS: ReadonlySet<string> = new Set(["v", "release", "device", "page", ...METRICS]);
const oneOf = <T extends string>(list: readonly T[], value: unknown): value is T => list.includes(value as T);

/**
 * The message, or null for anything that is not exactly it. Every value is one of a short fixed list, so there is no
 * room for a text, an address or an id; a number finer than the agreed step is refused for the same reason.
 * `release` must be the version that is running (an old open tab is not counted).
 */
export function parseFieldSpeed(input: unknown, release: string | null): FieldSpeed | null {
  if (typeof input !== "object" || input === null || Array.isArray(input) || !release) return null;
  const body = input as Record<string, unknown>;
  if (Object.keys(body).some((key) => !FIELDS.has(key))) return null;
  if (body.v !== 1 || body.release !== release) return null;
  if (!oneOf(FIELD_DEVICES, body.device) || !oneOf(FIELD_PAGES, body.page)) return null;
  const values: FieldSpeed["values"] = {};
  for (const metric of METRICS) {
    const value = body[metric];
    if (value === undefined) continue;
    const { step, max } = FIELD_METRICS[metric];
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > max || value % step !== 0) return null;
    values[metric] = value;
  }
  return Object.keys(values).length > 0 ? { release, device: body.device, page: body.page, values } : null;
}

/**
 * Adds one to ONE counter: which of the three measures counts is drawn before looking at what was sent, so a measure that
 * is often missing (INP needs a click) does not make another one count more often. Drawn but not sent: nothing is counted.
 * The week is the database's, in UTC. The version is only compared (parseFieldSpeed), never stored.
 */
export async function recordFieldSpeed(pool: Pool, { device, page, values }: FieldSpeed, drawn = METRICS[randomInt(METRICS.length)]): Promise<void> {
  const value = values[drawn];
  if (value === undefined) return;
  await pool.query(
    `INSERT INTO field_speed_counts AS counted (week, device, page, metric, value, hits)
     VALUES (date_trunc('week', now() AT TIME ZONE 'UTC')::date, $1, $2, $3, $4, 1)
     ON CONFLICT (week, device, page, metric, value) DO UPDATE SET hits = counted.hits + 1`,
    [device, page, drawn, value],
  );
}

/** 13 weeks from the start of the week. The database refuses to delete a younger row, whatever stands here. */
export const FIELD_SPEED_RETENTION_DAYS = 91;

/** For the purge role. Null: the table does not exist (migration 0022), so there is nothing to delete. */
export async function purgeFieldSpeed(pool: Pool, now: Date): Promise<number | null> {
  const { rows } = await pool.query<{ found: boolean }>("SELECT to_regclass('field_speed_counts') IS NOT NULL AS found");
  if (!rows[0]?.found) return null;
  const deleted = await pool.query("DELETE FROM field_speed_counts WHERE week < (least($1::timestamptz, now()) AT TIME ZONE 'UTC')::date - $2::integer",
    [now, FIELD_SPEED_RETENTION_DAYS]);
  return deleted.rowCount ?? 0;
}

/** Below this many values the database gives no percentile and no number (view field_speed_report). */
export const MIN_SAMPLE = 100;
/** `sample` in full tens. Both null: fewer than MIN_SAMPLE, how many is not said. */
export type SpeedLine = { metric: FieldMetric; device: Device } & ({ sample: number; p75: number } | { sample: null; p75: null });

/** One line per metric and device kind, also for those with too few values. p75: the smallest step that 75% stay within. */
export async function readFieldSpeed(db: Pick<Pool, "query">, page: FieldPage | "all" = "all"): Promise<SpeedLine[]> {
  const { rows } = await db.query<{ metric: string; device: string; p75: number; sample: number }>(
    "SELECT metric, device, p75, sample::float8 AS sample FROM field_speed_report WHERE page = $1", [page]);
  return METRICS.flatMap((metric) =>
    FIELD_DEVICES.map((device): SpeedLine => {
      const row = rows.find((r) => r.metric === metric && r.device === device);
      return row ? { metric, device, sample: row.sample, p75: row.p75 } : { metric, device, sample: null, p75: null };
    }),
  );
}

/** Usual limits for "good", in the units of FIELD_METRICS. */
const GOOD: Record<FieldMetric, number> = { cls: 10, inp: 200, lcp: 2_500 };

export function formatLine(line: SpeedLine): string {
  const label = `${line.metric.toUpperCase()} ${line.device.padEnd(7)}`;
  if (line.p75 === null) return `${label}  too few  (n < ${MIN_SAMPLE})`;
  const { metric, p75, sample } = line;
  const value = metric === "cls" ? (p75 / 100).toFixed(2) : `${p75} ms`;
  const shown = p75 === FIELD_METRICS[metric].max ? `${value} or more` : `<= ${value}`;
  return `${label}  p75 ${shown}  ${p75 <= GOOD[metric] ? "good" : "too slow"}  (n = ${sample} or a few more)`;
}
