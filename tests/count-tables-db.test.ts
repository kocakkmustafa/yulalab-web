import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { migrationText, openRoleDatabase, type RoleDatabase } from "./helpers/role-database";

/**
 * Migrations 0021 (mail_quota_hours, for YL-062) and 0022 (field_speed_counts, for YL-103): the files themselves, in the
 * order of a real roll-out and of the way back. The runner applies the chain up to 0020, then each file as the table owner.
 * The tests build on each other. The rights: tests/db-role-matrix.test.ts. The speed counter itself: tests/field-speed-db.test.ts.
 */
const SCHEMA = "t_ct";
const QUOTA = migrationText("0021_mail_quota_hours.sql");
const SPEED = migrationText("0022_field_speed_counts.sql");
const [F17, F18] = ["0017_manual_purge_send_marker.sql", "0018_purge_ended_gate_rows.sql"].map(migrationText);
const SEVEN = ["attributions", "leads", "data_requests_expired", "data_requests_deleted", "event_outbox", "request_gate_buckets", "request_gate_salts"];
const THIS_HOUR = "date_trunc('hour', now(), 'UTC')";
const THIS_WEEK = "date_trunc('week', now() AT TIME ZONE 'UTC')::date";

let db: RoleDatabase;
beforeAll(async () => {
  db = await openRoleDatabase(SCHEMA, "0020_narrow_database_rights.sql");
}, 180_000);
afterAll(async () => {
  await db?.close();
});

type Counts = Record<string, number>;
const byTarget = (rows: { target: string; n: number }[]): Counts => Object.fromEntries(rows.map((row) => [row.target, row.n]));
const run = async (dry: boolean, asOf = "now()") =>
  byTarget((await db.purge.query(`SELECT target, affected::int AS n FROM purge_expired(${dry}, ${asOf})`)).rows);
const view = async () => byTarget((await db.count.query(`SELECT target, affected::int AS n FROM ${SCHEMA}.purge_pending_counts`)).rows);
/** Every definition, right, rule, comment and membership, by name. */
const catalog = async () => (await db.admin.query(
  `SELECT string_agg(line, E'\\n' ORDER BY line COLLATE "C") AS all FROM (
     SELECT concat_ws(' ', c.relname, pg_get_userbyid(c.relowner), c.relacl, c.relrowsecurity, c.relforcerowsecurity, c.reloptions, obj_description(c.oid, 'pg_class'),
                      CASE WHEN c.relkind = 'v' THEN pg_get_viewdef(c.oid) END) AS line FROM pg_class c WHERE c.relnamespace = $1::regnamespace
     UNION ALL SELECT concat_ws(' ', a.attrelid::regclass, a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull, a.attacl) FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
                WHERE c.relnamespace = $1::regnamespace AND a.attnum > 0
     UNION ALL SELECT concat_ws(' ', polrelid::regclass, polname, polcmd, polpermissive, polroles::regrole[], pg_get_expr(polqual, polrelid), pg_get_expr(polwithcheck, polrelid)) FROM pg_policy
     UNION ALL SELECT concat_ws(' ', conrelid::regclass, conname, pg_get_constraintdef(oid)) FROM pg_constraint WHERE connamespace = $1::regnamespace
     UNION ALL SELECT concat_ws(' ', oid::regprocedure, proacl, prosrc, proconfig, prosecdef, obj_description(oid, 'pg_proc')) FROM pg_proc WHERE pronamespace = $1::regnamespace
     UNION ALL SELECT concat_ws(' ', roleid::regrole, member::regrole, admin_option, inherit_option, set_option) FROM pg_auth_members WHERE roleid = $2::regrole
     UNION ALL SELECT nspacl::text FROM pg_namespace WHERE oid = $1::regnamespace) x`, [SCHEMA, db.role.viewowner])).rows[0].all as string;

/** What the counting code of YL-062 does: one row per hour, made by whoever comes first. */
const countMail = (kind: "verification" | "staff", by: number) =>
  db.mail.query(`INSERT INTO mail_quota_hours AS q (hour, ${kind}) VALUES (${THIS_HOUR}, ${by}) ON CONFLICT (hour) DO UPDATE SET ${kind} = q.${kind} + ${by}`);
/** Mail hours and weeks on both sides of their limit; the third of each is the newest row that is due. */
const seedRows = async () => {
  await db.admin.query(`TRUNCATE mail_quota_hours, field_speed_counts`);
  await db.admin.query(`INSERT INTO mail_quota_hours (hour, staff) SELECT ${THIS_HOUR} - h * interval '1 hour', 1 FROM unnest(ARRAY[0, 1487, 1488, 2000]) h`);
  await db.admin.query(`INSERT INTO field_speed_counts SELECT ${THIS_WEEK} - 7 * w, 'phone', 'home', 'lcp', 1300, 5 FROM unnest(ARRAY[0, 13, 14, 20]) w`);
};
const weeksDue = async () => (await db.admin.query(`SELECT count(*)::int AS n FROM field_speed_counts WHERE week < (now() AT TIME ZONE 'UTC')::date - 91`)).rows[0].n as number;

let base: string;
let withBoth: string;

describe("before and at the roll-out", () => {
  it("0022 refuses to come first, and a file that stops leaves nothing behind", async () => {
    base = await catalog();
    expect(Object.keys(await run(true))).toEqual(SEVEN);
    await expect(db.apply(SPEED)).rejects.toThrow("apply 0021 before 0022");
    await expect(db.apply(`${QUOTA}; SELECT 1 / 0`)).rejects.toThrow("division by zero");
    for (const name of ["purge", "intake", "mail", "view_owner"]) {
      await expect(db.apply(`SELECT set_config('yulalab.${name}_role', '${db.role.count}', true); ${QUOTA}`), name).rejects.toThrow("does not name the role");
    }
    await expect(db.apply(`SELECT set_config('yulalab.count_role', '', true); ${QUOTA}`)).rejects.toThrow("must name existing roles");
    await expect(db.apply(`CREATE TABLE mail_quota_hours (hour timestamptz); ${QUOTA}`)).rejects.toThrow("is not the table of 0021");
    // As psql does without --single-transaction: it stops before it changes anything.
    const client = await db.owner.connect();
    try {
      await client.query("SELECT set_config('yulalab.one_transaction_0021', 'on', true)");
      await expect(client.query(QUOTA.slice(QUOTA.indexOf("DO $mig$")))).rejects.toThrow("in one transaction");
    } finally {
      client.release(true);
    }
    expect(await catalog()).toBe(base);
  });

  it("applies while a form, a mail run and a backup hold their tables, one topic per file, and runs again without a change", async () => {
    const busy = await db.admin.connect();
    try {
      await busy.query("BEGIN; LOCK TABLE leads, data_requests, event_outbox, attributions, request_gate_buckets IN ROW EXCLUSIVE MODE");
      await db.apply(QUOTA);
      expect(await catalog()).not.toContain("field_speed_counts");
      expect(Object.keys(await run(true))).toEqual([...SEVEN, "mail_quota_hours"]);
      await db.apply(SPEED);
    } finally {
      await busy.query("ROLLBACK");
      busy.release();
    }
    withBoth = await catalog();
    for (const file of [QUOTA, SPEED, QUOTA]) await db.apply(file);
    expect(await catalog()).toBe(withBoth);
    // No right, rule, column or check of a table that was there before is different.
    const older = base.split("\n").filter((line) => /^(attributions|leads|lead_consents|event_outbox|data_requests|request_gate_buckets|request_gate_salts|mail_drain_lease)\b/.test(line));
    expect(older.length).toBeGreaterThan(80);
    expect(older.filter((line) => !withBoth.split("\n").includes(line)).map((line) => line.split(" {")[0]))
      .toEqual(["leads display_locale text f"]); // the one right 0021 names: the mail role reads the page language of a lead
  });
});

describe("the hourly mail count (0021)", () => {
  beforeEach(() => db.admin.query("TRUNCATE mail_quota_hours, field_speed_counts"));

  it("fifty mails at once end in one row; a refused one can be taken off; the forms read it", async () => {
    await Promise.all(Array.from({ length: 50 }, (_, i) => countMail(i % 5 ? "verification" : "staff", 1)));
    await db.mail.query(`UPDATE mail_quota_hours SET staff = staff - 1 WHERE hour = ${THIS_HOUR}`);
    expect((await db.intake.query("SELECT verification, staff FROM mail_quota_hours")).rows).toEqual([{ verification: 40, staff: 9 }]);
  });

  it("takes whole hours and numbers from zero up, nothing else", async () => {
    for (const hour of ["now() + interval '1 microsecond'", `${THIS_HOUR} + interval '30 minutes'`, "'infinity'", "'-infinity'"]) {
      if (hour.startsWith("now") && new Date().getUTCMinutes() === 0) continue;
      await expect(db.mail.query(`INSERT INTO mail_quota_hours (hour) VALUES (${hour})`), hour)
        .rejects.toMatchObject({ code: expect.stringMatching(/^(23514|42501)$/) }); // the check, or the row rule before it
    }
    await countMail("staff", 1);
    await expect(db.mail.query("UPDATE mail_quota_hours SET staff = staff - 2")).rejects.toMatchObject({ code: "23514" });
    // The same hour, written from a session in another time zone, is the same row.
    await db.mail.query("INSERT INTO mail_quota_hours (hour) VALUES (date_trunc('hour', now(), 'Europe/Istanbul')) ON CONFLICT DO NOTHING");
    expect((await db.admin.query("SELECT 1 FROM mail_quota_hours")).rowCount).toBe(1);
  });
});

describe("the purge of both tables", () => {
  it("the dry run, the count view and the real run agree; only what is past its period goes, whatever the caller's clock or time zone says", async () => {
    await seedRows();
    const due = { mail_quota_hours: 2, field_speed_counts: await weeksDue() };
    expect(due.field_speed_counts).toBeGreaterThanOrEqual(2);
    expect(await run(true)).toMatchObject(due);
    expect(await view()).toEqual(await run(true));
    // A clock ahead: a real run deletes nothing early; a forecast further ahead counts what will be due then.
    expect(await run(true, "now() + interval '4 minutes'")).toMatchObject(due);
    expect(await run(true, "now() + interval '400 days'")).toMatchObject({ mail_quota_hours: 4, field_speed_counts: 4 });
    const client = await db.purge.connect();
    try {
      for (const zone of ["Pacific/Kiritimati", "Etc/GMT+12", "Europe/Istanbul"]) {
        await client.query(`BEGIN; SET LOCAL TimeZone = '${zone}'`);
        const { rows } = await client.query("SELECT target, affected::int AS n FROM purge_expired(false, now() + interval '4 minutes')");
        expect(byTarget(rows), zone).toMatchObject(due);
        await client.query("ROLLBACK");
      }
    } finally {
      client.release(true);
    }
    expect(await run(false)).toMatchObject(due);
    expect(await run(false)).toEqual(Object.fromEntries([...SEVEN, "mail_quota_hours", "field_speed_counts"].map((target) => [target, 0])));
    expect((await db.admin.query(`SELECT round(extract(epoch FROM ${THIS_HOUR} - hour) / 3600)::int AS age FROM mail_quota_hours ORDER BY 1`)).rows).toEqual([{ age: 0 }, { age: 1487 }]);
    expect(await weeksDue()).toBe(0);
    // The role itself reaches no younger row, whatever it writes.
    for (const table of ["mail_quota_hours", "field_speed_counts"]) expect((await db.purge.query(`DELETE FROM ${table}`)).rowCount, table).toBe(0);
  });
});

describe("the way back", () => {
  /** The rollback as the header of the file says it. */
  const dropLine = (sql: string) => [...sql.matchAll(/^-- {3}(DROP (?:VIEW|TABLE) \w+;)$/gm)].map((match) => match[1]).join(" ");
  const seven = async () => expect(Object.keys(await run(true))).toEqual(SEVEN);

  it("0022 back: 0017, 0018, 0021, then the table; the hourly count stays and is still purged", async () => {
    await seedRows();
    await expect(db.apply(dropLine(SPEED))).rejects.toThrow("other objects depend on it"); // never first, never with CASCADE
    for (const step of [F17, F18, QUOTA, dropLine(SPEED)]) await db.apply(step);
    expect(await run(false)).toMatchObject({ mail_quota_hours: 2 });
    expect(await view()).toMatchObject({ mail_quota_hours: 0, field_speed_counts: 0 });
    await db.apply(SPEED);
    expect(await catalog()).toBe(withBoth);
  });

  it("both back: the purge is the one of 0018 again, and both files apply once more to the same end", async () => {
    for (const step of [F17, F18, QUOTA, dropLine(SPEED), F17, F18, dropLine(QUOTA)]) await db.apply(step);
    await seven();
    expect(await run(false)).toEqual(Object.fromEntries(SEVEN.map((target) => [target, 0])));
    expect(await view()).toEqual({ ...await run(true), mail_quota_hours: 0, field_speed_counts: 0 });
    const text = await catalog();
    expect(text).toContain("yulalab:migration=0018:");
    for (const file of [QUOTA, SPEED]) await db.apply(file);
    expect(await catalog()).toBe(withBoth);
  });
});
