import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { FIELD_DEVICES, FIELD_METRICS, FIELD_PAGES, type FieldMetric } from "@/lib/field-speed";
import { FIELD_SPEED_RETENTION_DAYS, purgeFieldSpeed, readFieldSpeed, recordFieldSpeed, type SpeedLine } from "@/server/field-speed";
import { testDatabaseUrl } from "./helpers/attribution-db";
import { migrationText, openRoleDatabase, type RoleDatabase } from "./helpers/role-database";

/** YL-103: the table and the report of migration 0022 and the code around them, against a real PostgreSQL with real roles. */
const SCHEMA = "t_field_speed";
const ROOT = path.resolve(import.meta.dirname, "..");
const METRICS = Object.keys(FIELD_METRICS) as FieldMetric[];
const MONDAY = "date_trunc('week', now() AT TIME ZONE 'UTC')::date";

let db: RoleDatabase;
let admin: Pool;
let tally: Pool;
let purge: Pool;

beforeAll(async () => {
  db = await openRoleDatabase(SCHEMA);
  ({ admin, tally, purge } = db);
}, 180_000);

afterAll(async () => {
  await db?.close();
});

beforeEach(async () => {
  await admin.query("TRUNCATE field_speed_counts");
});

const speed = { release: "a1".repeat(20), device: "phone", page: "home", values: { lcp: 1300, inp: 190, cls: 8 } } as const;
/** Made-up counts, `weeks` before the running one. */
const add = (weeks: number, device: string, page: string, metric: string, value: number, hits: number) =>
  admin.query(`INSERT INTO field_speed_counts (week, device, page, metric, value, hits) VALUES (${MONDAY} - 7 * $1::int, $2, $3, $4, $5, $6)
               ON CONFLICT (week, device, page, metric, value) DO UPDATE SET hits = field_speed_counts.hits + excluded.hits`, [weeks, device, page, metric, value, hits]);

it("of one page load exactly one value is counted, and parallel ones end in one row per value", async () => {
  await recordFieldSpeed(tally, speed);
  expect((await admin.query("SELECT sum(hits)::int AS n FROM field_speed_counts")).rows).toEqual([{ n: 1 }]);
  await admin.query("TRUNCATE field_speed_counts");
  await Promise.all(Array.from({ length: 60 }, (_, i) => recordFieldSpeed(tally, speed, METRICS[i % 3])));
  await recordFieldSpeed(tally, { ...speed, values: { cls: 8 } }, "inp"); // drawn, but the browser did not send it
  const { rows } = await admin.query("SELECT metric, value, hits::int, extract(isodow FROM week)::int AS day FROM field_speed_counts ORDER BY metric");
  expect(rows).toEqual([
    { metric: "cls", value: 8, hits: 20, day: 1 }, { metric: "inp", value: 190, hits: 20, day: 1 }, { metric: "lcp", value: 1300, hits: 20, day: 1 },
  ]);
});

it("takes every value the site can send, and nothing finer or longer", async () => {
  for (const device of FIELD_DEVICES) for (const page of FIELD_PAGES) for (const metric of METRICS) {
    await recordFieldSpeed(tally, { ...speed, device, page, values: { [metric]: FIELD_METRICS[metric].max } }, metric);
  }
  const tooFine = (over: object, metric: FieldMetric) => recordFieldSpeed(tally, { ...speed, ...over } as never, metric);
  for (const [over, metric] of [
    [{ page: "/contact" }, "lcp"], [{ page: "all" }, "lcp"], [{ device: "iPhone" }, "lcp"],
    [{ values: { lcp: 1234 } }, "lcp"], [{ values: { inp: 2010 } }, "inp"], [{ values: { cls: 101 } }, "cls"],
  ] as const) {
    await expect(tooFine(over, metric), JSON.stringify(over)).rejects.toMatchObject({ code: "23514" });
  }
});

it("the table has no place for a visitor, a version or a time, and the login for counting reaches the running week only", async () => {
  const { rows } = await admin.query("SELECT string_agg(column_name, ' ' ORDER BY ordinal_position) AS all FROM information_schema.columns WHERE table_schema = $1 AND table_name = 'field_speed_counts'", [SCHEMA]);
  expect(rows[0].all).toBe("week device page metric value hits");
  await add(1, "phone", "home", "lcp", 1300, 1);
  await recordFieldSpeed(tally, speed, "lcp");
  expect((await tally.query(`SELECT week = ${MONDAY} AS running FROM field_speed_counts`)).rows).toEqual([{ running: true }]);
  expect((await tally.query("UPDATE field_speed_counts SET hits = 7")).rowCount).toBe(1);
  for (const week of [`${MONDAY} - 7`, `${MONDAY} + 7`]) {
    await expect(tally.query(`INSERT INTO field_speed_counts VALUES (${week}, 'phone', 'home', 'lcp', 1300, 1)`), week).rejects.toMatchObject({ code: "42501" });
  }
});

/** The 75th percentile worked out the slow way, from the single values: the smallest one that at least 75% do not exceed. */
const slowP75 = (values: number[]) => [...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.75) - 1];

it("the report is right: made-up weeks, compared with percentiles worked out from every single value", async () => {
  // A fixed sequence, not random: the same numbers on every machine.
  let state = 7;
  const next = (below: number) => (state = (state * 48_271) % 2_147_483_647) % below;
  const expected: { page: string; device: string; metric: string; value: number }[] = [];
  const size = { phone: 700, tablet: 60, desktop: 330 } as const;
  for (const device of FIELD_DEVICES) for (const metric of METRICS) for (let i = 0; i < size[device]; i++) {
    const { step, max } = FIELD_METRICS[metric];
    const page = FIELD_PAGES[next(3)];
    const value = Math.min(max, next(Math.floor(max / step / (1 + next(4))) + 1) * step);
    await add(1 + next(4), device, page, metric, value, 1);
    expected.push({ page, device, metric, value });
  }
  for (const outside of [0, 5]) await add(outside, "phone", "home", "lcp", 10_000, 5_000); // the running week and an older one: must not move a number

  let withNumber = 0;
  for (const page of ["all", ...FIELD_PAGES] as const) {
    const lines = await readFieldSpeed(db.count, page);
    expect(lines).toHaveLength(9);
    for (const line of lines) {
      const values = expected.filter((e) => e.device === line.device && e.metric === line.metric && (page === "all" || e.page === page)).map((e) => e.value);
      const right: Partial<SpeedLine> = values.length < 100 ? { sample: null, p75: null } : { sample: Math.floor(values.length / 10) * 10, p75: slowP75(values) };
      expect(line, `${page} ${line.device} ${line.metric} n=${values.length}`).toMatchObject(right);
      if (right.p75 !== null) withNumber++;
    }
  }
  expect(withNumber).toBeGreaterThanOrEqual(20);
}, 60_000);

it("the limits exactly: 99 say nothing, 100 do; 75 of 100 are enough, 74 are not", async () => {
  await add(1, "phone", "lab", "lcp", 2300, 75);
  await add(4, "phone", "lab", "lcp", 9000, 24);
  expect((await db.count.query("SELECT * FROM field_speed_report")).rowCount).toBe(0);
  await add(4, "phone", "lab", "lcp", 9000, 1);
  const lcp = async (page: "lab" | "all") => (await readFieldSpeed(db.count, page)).find((l) => l.metric === "lcp" && l.device === "phone");
  expect(await lcp("lab")).toEqual({ metric: "lcp", device: "phone", sample: 100, p75: 2300 });
  expect(await lcp("all")).toEqual(await lcp("lab"));
  await admin.query("UPDATE field_speed_counts SET hits = CASE value WHEN 2300 THEN 74 ELSE 26 END");
  expect(await lcp("lab")).toMatchObject({ p75: 9000 });
});

it("the script the founder runs prints the report with the read-only role, which reaches no table", async () => {
  await add(1, "phone", "home", "lcp", 2300, 412);
  await add(1, "tablet", "home", "lcp", 2300, 9);
  await add(2, "desktop", "home", "cls", 14, 120);
  const url = new URL(testDatabaseUrl(SCHEMA));
  Object.assign(url, { pathname: `/${SCHEMA}_db`, username: db.role.count, password: "" });
  url.searchParams.delete("options");
  const run = (...args: string[]) => promisify(execFile)(path.join(ROOT, "node_modules/.bin/tsx"), ["scripts/ops/field-speed-report.ts", ...args], {
    cwd: ROOT, env: { PATH: process.env.PATH, YULA_COUNT_DATABASE_URL: url.toString(), YULA_DATABASE_SCHEMA: SCHEMA } as never,
  });
  expect(await run()).toEqual({ stderr: "", stdout: `Last four full weeks · page: all
CLS phone    too few  (n < 100)
CLS tablet   too few  (n < 100)
CLS desktop  p75 <= 0.14  too slow  (n = 120 or a few more)
INP phone    too few  (n < 100)
INP tablet   too few  (n < 100)
INP desktop  too few  (n < 100)
LCP phone    p75 <= 2300 ms  good  (n = 410 or a few more)
LCP tablet   too few  (n < 100)
LCP desktop  too few  (n < 100)
` });
  expect((await run("--page", "lab")).stdout.match(/too few/g)).toHaveLength(9);
  for (const sql of ["SELECT week FROM field_speed_counts", "DELETE FROM field_speed_report", "SELECT 1 FROM leads"]) {
    await expect(db.count.query(sql), sql).rejects.toThrow(/permission denied|cannot delete/);
  }
  for (const pool of [tally, db.intake, db.mail, purge]) await expect(pool.query("SELECT 1 FROM field_speed_report")).rejects.toMatchObject({ code: "42501" });
}, 30_000);

it("the daily step deletes only weeks past 13 weeks, whatever clock it is given, and nothing but this table", async () => {
  // The site's number and the four places in the migration are one: 13 weeks, first due on the 92nd day.
  expect(FIELD_SPEED_RETENTION_DAYS).toBe(91);
  const sql = migrationText("0022_field_speed_counts.sql");
  expect(sql.match(/::date - (\d+)( RETURNING|\)\$policy)/g)).toEqual(["::date - 91)$policy", "::date - 91 RETURNING"]);
  expect(sql).toContain("q.week + 92");
  for (const weeks of [0, 12, 13, 14, 20]) await add(weeks, "phone", "home", "lcp", 1300, 5);
  await admin.query("INSERT INTO mail_quota_hours (hour, staff) VALUES (date_trunc('hour', now(), 'UTC') - interval '2000 hours', 1)");
  const due = `week < (now() AT TIME ZONE 'UTC')::date - 91`;
  const { rows: [{ n }] } = await admin.query(`SELECT count(*)::int AS n FROM field_speed_counts WHERE ${due}`);
  expect(n).toBeGreaterThanOrEqual(2);
  expect(await purgeFieldSpeed(purge, new Date(Date.now() - 400 * 86_400_000))).toBe(0);
  expect(await purgeFieldSpeed(purge, new Date(Date.now() + 400 * 86_400_000))).toBe(n);
  expect(await purgeFieldSpeed(purge, new Date())).toBe(0);
  expect((await admin.query("SELECT 1 FROM field_speed_counts")).rowCount).toBe(5 - n);
  expect((await admin.query("SELECT 1 FROM mail_quota_hours")).rowCount).toBe(1);
  // The statement itself, without the row rule: as the superuser, with a clock far ahead, it still takes the database's.
  for (const weeks of [0, 12, 14]) await add(weeks, "tablet", "home", "lcp", 1300, 5);
  expect(await purgeFieldSpeed(admin, new Date(Date.now() + 400 * 86_400_000))).toBe(1);
  // Without the table the step has nothing to do; an error that is not "no table" is one.
  await admin.query("ALTER TABLE field_speed_counts RENAME TO away");
  expect(await purgeFieldSpeed(purge, new Date())).toBeNull();
  await admin.query("ALTER TABLE away RENAME TO field_speed_counts");
  await expect(purgeFieldSpeed(db.mail, new Date())).rejects.toMatchObject({ code: "42501" });
});

it("a second run of 0022 keeps the counts", async () => {
  await add(1, "phone", "home", "lcp", 1300, 5);
  // With 0025 behind it, 0022 alone stops by itself; the way of the header of 0025.
  await expect(db.apply(migrationText("0022_field_speed_counts.sql"))).rejects.toThrow("apply 0021 before 0022");
  for (const file of ["0017_manual_purge_send_marker.sql", "0018_purge_ended_gate_rows.sql", "0021_mail_quota_hours.sql", "0022_field_speed_counts.sql",
    "0025_data_request_proofs.sql"]) await db.apply(migrationText(file));
  expect((await admin.query("SELECT hits::int FROM field_speed_counts")).rows).toEqual([{ hits: 5 }]);
});
