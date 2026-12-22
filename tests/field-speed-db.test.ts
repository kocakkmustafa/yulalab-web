import { readFileSync } from "node:fs";
import path from "node:path";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { FIELD_DEVICES, FIELD_METRICS, FIELD_PAGES, type FieldMetric } from "@/lib/field-speed";
import { readFieldSpeed, recordFieldSpeed } from "@/server/field-speed";
import { testDatabaseUrl } from "./helpers/attribution-db";

/** YL-103: the requested table, exactly as written in the document, against a real PostgreSQL with real roles. */
const SCHEMA = "t_field_speed";
const [INTAKE, MAIL, PURGE] = ["intake", "mail", "purge"].map((role) => `t_field_speed_${role}`);
const [, TABLE_SQL, PURGE_SQL] = readFileSync(path.resolve(import.meta.dirname, "../docs/operations/field-speed.md"), "utf8")
  .split("```sql\n").map((part) => part.split("```")[0]);
const SHA = "a1".repeat(20);

let admin: Pool;
let intake: Pool;
let mail: Pool;
let purge: Pool;
const login = (role: string) => {
  const url = new URL(testDatabaseUrl(SCHEMA));
  url.username = role;
  return new Pool({ connectionString: url.toString(), max: 5, options: `-c search_path=${SCHEMA}` });
};

beforeAll(async () => {
  admin = new Pool({ connectionString: testDatabaseUrl(SCHEMA), max: 1 });
  await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  await admin.query(`DROP ROLE IF EXISTS ${INTAKE}, ${MAIL}, ${PURGE}`);
  await admin.query(`CREATE SCHEMA ${SCHEMA}`);
  for (const role of [INTAKE, MAIL, PURGE]) {
    await admin.query(`CREATE ROLE ${role} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT`);
    await admin.query(`GRANT USAGE ON SCHEMA ${SCHEMA} TO ${role}`);
  }
  await admin.query(`BEGIN; SET LOCAL search_path = ${SCHEMA};
    SELECT set_config('yulalab.intake_role', '${INTAKE}', true), set_config('yulalab.mail_role', '${MAIL}', true),
           set_config('yulalab.purge_role', '${PURGE}', true);
    ${TABLE_SQL} COMMIT;`);
  [intake, mail, purge] = [INTAKE, MAIL, PURGE].map(login);
});

afterAll(async () => {
  await Promise.all([intake, mail, purge].map((pool) => pool?.end()));
  await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  await admin.query(`DROP ROLE IF EXISTS ${INTAKE}, ${MAIL}, ${PURGE}`);
  await admin.end();
});

beforeEach(async () => {
  await admin.query("TRUNCATE field_speed_counts");
});

const speed = { release: SHA, device: "phone", page: "home", values: { lcp: 1300, inp: 190, cls: 8 } } as const;

it("counts parallel messages in one row per value and reports them with the sample size", async () => {
  await Promise.all(Array.from({ length: 100 }, () => recordFieldSpeed(intake, speed)));
  const { rows } = await admin.query("SELECT metric, value, hits::int, extract(isodow FROM week)::int AS day FROM field_speed_counts ORDER BY metric");
  expect(rows).toEqual([
    { metric: "cls", value: 8, hits: 100, day: 1 }, { metric: "inp", value: 190, hits: 100, day: 1 }, { metric: "lcp", value: 1300, hits: 100, day: 1 },
  ]);
  const phone = (await readFieldSpeed(intake)).filter((line) => line.device === "phone");
  expect(phone).toEqual([
    { metric: "cls", device: "phone", sample: 100, p75: 8 }, { metric: "inp", device: "phone", sample: 100, p75: 190 },
    { metric: "lcp", device: "phone", sample: 100, p75: 1300 },
  ]);
  for (const only of [{ page: "lab" }, { release: "b2".repeat(20) }]) {
    expect((await readFieldSpeed(intake, only)).every((line) => line.sample === 0 && line.p75 === null)).toBe(true);
  }
});

it("takes every value the site can send, and nothing finer or longer", async () => {
  for (const device of FIELD_DEVICES) for (const page of FIELD_PAGES) {
    const values = Object.fromEntries(Object.entries(FIELD_METRICS).map(([metric, { max }]) => [metric, max])) as Record<FieldMetric, number>;
    await recordFieldSpeed(intake, { release: SHA, device, page, values });
  }
  const add = (over: object) => recordFieldSpeed(intake, { ...speed, ...over } as never);
  for (const over of [{ page: "/contact" }, { device: "iPhone" }, { release: "a@b.co" }, { values: { lcp: 1234 } }, { values: { inp: 2010 } }, { values: { cls: 101 } }]) {
    await expect(add(over)).rejects.toMatchObject({ code: "23514" });
  }
});

it("gives each role only what it needs, and the purge only weeks past 13 weeks", async () => {
  await recordFieldSpeed(intake, speed);
  await admin.query(`INSERT INTO field_speed_counts SELECT week - 91, release, device, page, metric, value, hits FROM field_speed_counts
                     UNION ALL SELECT week - 98, release, device, page, metric, value, hits FROM field_speed_counts`);
  const denied = { code: "42501" };
  await expect(intake.query("DELETE FROM field_speed_counts")).rejects.toMatchObject(denied);
  await expect(intake.query("UPDATE field_speed_counts SET page = 'lab'")).rejects.toMatchObject(denied);
  const insert = "INSERT INTO field_speed_counts SELECT * FROM field_speed_counts";
  for (const sql of ["SELECT week FROM field_speed_counts", insert, "UPDATE field_speed_counts SET hits = 1", "DELETE FROM field_speed_counts"]) {
    await expect(mail.query(sql)).rejects.toMatchObject(denied);
  }
  for (const sql of [insert, "UPDATE field_speed_counts SET hits = 1"]) await expect(purge.query(sql)).rejects.toMatchObject(denied);
  await expect(purge.query("SELECT hits FROM field_speed_counts")).rejects.toMatchObject(denied);
  const due = `week < (now() AT TIME ZONE 'UTC')::date - 91`;
  const { rows: [{ n }] } = await admin.query(`SELECT count(*)::int AS n FROM field_speed_counts WHERE ${due}`);
  expect(n).toBeGreaterThanOrEqual(3);
  expect((await purge.query(PURGE_SQL.replace("as_of", "(now() + interval '900 days')"))).rowCount).toBe(n);
  expect((await admin.query(`SELECT 1 FROM field_speed_counts WHERE ${due}`)).rowCount).toBe(0);
  expect((await admin.query("SELECT 1 FROM field_speed_counts")).rowCount).toBe(9 - n);
});
