/**
 * YL-103: the server half of the anonymous speed measurement. docs/operations/field-speed.md.
 *
 * Only counters are kept: "this week, this version, this kind of page and device, LCP up to 1200 ms: 7 times". There is
 * no row per visit; with very few visitors the counters of one visit can still be recognised as belonging together.
 */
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

/** Adds one to the counter of each value. The week is the database's, in UTC; rows are locked in one fixed order. */
export async function recordFieldSpeed(pool: Pool, { release, device, page, values }: FieldSpeed): Promise<void> {
  const metrics = METRICS.filter((metric) => values[metric] !== undefined);
  await pool.query(
    `INSERT INTO field_speed_counts (week, release, device, page, metric, value, hits)
     SELECT date_trunc('week', now() AT TIME ZONE 'UTC')::date, $1, $2, $3, m, v, 1
       FROM unnest($4::text[], $5::integer[]) AS t(m, v) ORDER BY m
     ON CONFLICT (week, release, device, page, metric, value) DO UPDATE SET hits = field_speed_counts.hits + 1`,
    [release, device, page, metrics, metrics.map((metric) => values[metric])],
  );
}

/** Below this many page loads a 75th percentile is not shown. */
export const MIN_SAMPLE = 100;
export type SpeedLine = { metric: FieldMetric; device: Device; sample: number; p75: number | null };
export type CountRow = { metric: string; device: string; value: number; hits: number };

/** One line per metric and device kind, also for those without any value. p75: the smallest step that 75% stay within. */
export function summarise(rows: readonly CountRow[]): SpeedLine[] {
  return METRICS.flatMap((metric) =>
    FIELD_DEVICES.map((device) => {
      const own = rows.filter((row) => row.metric === metric && row.device === device).sort((a, b) => a.value - b.value);
      const sample = own.reduce((sum, row) => sum + row.hits, 0);
      if (sample < MIN_SAMPLE) return { metric, device, sample, p75: null };
      let within = 0;
      const reached = own.find((row) => (within += row.hits) >= sample * 0.75);
      return { metric, device, sample, p75: reached?.value ?? null };
    }),
  );
}

/** The four full weeks before this one and the running week, optionally for one kind of page or one version. */
export async function readFieldSpeed(pool: Pool, only: { page?: string; release?: string } = {}): Promise<SpeedLine[]> {
  const { rows } = await pool.query<CountRow>(
    `SELECT metric, device, value, sum(hits)::float8 AS hits FROM field_speed_counts
      WHERE week >= date_trunc('week', now() AT TIME ZONE 'UTC')::date - 28
        AND ($1::text IS NULL OR page = $1) AND ($2::text IS NULL OR release = $2)
      GROUP BY metric, device, value`,
    [only.page ?? null, only.release ?? null],
  );
  return summarise(rows);
}

export function formatLine({ metric, device, sample, p75 }: SpeedLine): string {
  const label = `${metric.toUpperCase()} ${device.padEnd(7)}`;
  if (p75 === null) return `${label}  too few  (n = ${sample}, needs ${MIN_SAMPLE})`;
  const value = metric === "cls" ? (p75 / 100).toFixed(2) : `${p75} ms`;
  return `${label}  p75 ${p75 === FIELD_METRICS[metric].max ? `${value} or more` : `<= ${value}`}  (n = ${sample})`;
}
