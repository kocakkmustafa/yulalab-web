import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readVisits } from "@/server/attribution";
import { testDatabaseUrl } from "./helpers/attribution-db";
import { migrationText, openRoleDatabase, type RoleDatabase } from "./helpers/role-database";

/**
 * YL-052g: migration 0024, the only way of the visit report into the database. Every migration, the real roles, the real script.
 * The count login gets the owner's numbers, never a row; whoever would see only a part gets an error, never a smaller number.
 */
const S = "t_vt";
const MIGRATION = migrationText("0024_visit_totals.sql");
const ROLLBACK = [...MIGRATION.matchAll(/^-- {3}((?:SET LOCAL|DROP|REVOKE) .*;)$/gm)].map((m) => m[1]).join("\n").replace("<view owner role>", `${S}_viewowner`);
const TOTALS = "SELECT day::text, event, product, visits::int, messages::int FROM visit_totals(30)";
const hash = (n: number) => n.toString(16).padStart(64, "0");

let db: RoleDatabase;
beforeAll(async () => { db = await openRoleDatabase(S); }, 180_000);
afterAll(async () => { await db?.close(); }, 60_000);

/** A row at midnight in Istanbul `daysAgo` days ago plus `offset`, as recordAttribution() writes it (offset 0). */
const visit = (n: number, daysAgo: number, event = "home_view", product: string | null = null, offset = "0") => db.admin.query(
  `INSERT INTO attributions (event_version, session_id_hash, event_name, product_slug, locale, page_path, created_at, purge_at)
   SELECT 1, $1, $2, $3, 'tr', '/', at, at + interval '30 days'
     FROM (SELECT ((now() AT TIME ZONE 'Europe/Istanbul')::date - $4::int)::timestamp AT TIME ZONE 'Europe/Istanbul' + $5::interval AS at) x`,
  [hash(n), event, product, daysAgo, offset]);
const day = async (daysAgo: number) => (await db.admin.query("SELECT ((now() AT TIME ZONE 'Europe/Istanbul')::date - $1::int)::text AS d", [daysAgo])).rows[0].d as string;
const totals = async () => (await db.count.query(TOTALS)).rows;
const owner = async () => readVisits(db.admin, (await db.admin.query("SELECT now()")).rows[0].now);
const code = (work: Promise<unknown>) => work.then(() => "allowed", (e: { code?: string; message: string }) => {
  expect(e.message).not.toMatch(/[0-9a-f]{32}/);
  return e.code;
});
const rights = async () => (await db.admin.query(
  `SELECT string_agg(line, E'\\n' ORDER BY line COLLATE "C") AS all FROM (
     SELECT concat_ws(' ', c.relname, a.attname, acl.grantee::regrole, acl.privilege_type) AS line FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid, aclexplode(a.attacl) acl WHERE c.relnamespace = $1::regnamespace
     UNION ALL SELECT concat_ws(' ', c.relname, acl.grantee::regrole, acl.privilege_type) FROM pg_class c, aclexplode(c.relacl) acl WHERE c.relnamespace = $1::regnamespace
     UNION ALL SELECT concat_ws(' ', polrelid::regclass, polname, polcmd, polpermissive, polroles::regrole[], pg_get_expr(polqual, polrelid)) FROM pg_policy
     UNION ALL SELECT concat_ws(' ', n.nspname, acl.grantee::regrole, acl.privilege_type) FROM pg_namespace n, aclexplode(n.nspacl) acl WHERE n.oid = $1::regnamespace
     UNION ALL SELECT concat_ws(' ', roleid::regrole, member::regrole, admin_option, inherit_option, set_option) FROM pg_auth_members WHERE roleid = '${S}_viewowner'::regrole
     UNION ALL SELECT concat_ws(' ', oid::regprocedure, proowner::regrole, prosecdef, provolatile, proconfig, proacl, prosrc) FROM pg_proc WHERE pronamespace = $1::regnamespace) x`, [S])).rows[0].all as string;

async function script(login: string) {
  const url = new URL(testDatabaseUrl(S));
  url.pathname = `/${S}_db`;
  url.searchParams.delete("options");
  Object.assign(url, { username: login, password: "" });
  return promisify(execFile)(process.execPath, ["--import", "tsx", "scripts/ops/visit-report.ts"], {
    cwd: path.resolve(import.meta.dirname, ".."),
    env: { ...process.env, YULA_COUNT_DATABASE_URL: url.toString(), YULA_DATABASE_SCHEMA: S },
  });
}

beforeEach(async () => {
  await db.admin.query("DELETE FROM attributions");
  // Today: three visits, one of them twice and with a product. Day 29 is the first one shown, day 30 may be partly deleted.
  for (const n of [1, 2, 3, 3]) await visit(n, 0);
  await visit(3, 0, "store_outbound", "lifeos");
  await visit(1, 0, "product_view", "lifeos");
  await visit(1, 1);
  await visit(4, 1, "home_view", null, "23 hours 59 minutes 59.999 seconds"); // the last moment of yesterday
  await visit(5, 29);
  await visit(6, 29, "home_view", null, "-1 millisecond"); // still the day before
  await visit(7, 30);
  await visit(8, -1); // a row that is dated ahead
});

describe("the count login", () => {
  it("gets the numbers the owner of the data gets, day by day in Istanbul", async () => {
    const [today, yesterday, first] = [await day(0), await day(1), await day(29)];
    const lines = await totals();
    expect(lines.map((r) => [r.day, r.event, r.product, r.visits, r.messages])).toEqual([
      [first, null, null, 1, 1], [first, "home_view", null, 1, 1],
      [yesterday, null, null, 2, 2], [yesterday, "home_view", null, 2, 2],
      [today, null, null, 3, 6], [today, "home_view", null, 3, 4], [today, "product_view", "lifeos", 1, 1], [today, "store_outbound", "lifeos", 1, 1],
    ]);
    expect(lines).toEqual(await owner());
    // Fewer days: the same lines, only fewer.
    expect((await db.count.query(TOTALS.replace("30", "1"))).rows).toEqual(lines.filter((r) => r.day === today));
    expect((await db.count.query(TOTALS.replace("30", "2"))).rows).toEqual(lines.filter((r) => r.day !== first));
  });

  it("gets them whatever it sets in its own session, or none", async () => {
    const lines = await totals();
    const client = await db.count.connect();
    try {
      await client.query("SET TimeZone = 'Pacific/Kiritimati'; SET DateStyle = 'SQL, DMY'; SET search_path = pg_temp");
      const again = await client.query(`SELECT to_char(day, 'YYYY-MM-DD') AS day, event, product, visits::int, messages::int FROM ${S}.visit_totals(30)`);
      expect(again.rows).toEqual(lines);
      await client.query("SET row_security = off");
      expect(await code(client.query(`SELECT * FROM ${S}.visit_totals(30)`))).toBe("42501");
    } finally {
      client.release(true);
    }
  });

  it("chooses nothing but 1 to 30 days", async () => {
    for (const days of ["0", "31", "-1", "2147483647", "NULL"]) expect(await code(db.count.query(`SELECT * FROM visit_totals(${days})`)), days).toBe("22023");
    for (const text of ["'x'::text", "'30'::text"]) expect(await code(db.count.query(`SELECT * FROM visit_totals(${text})`)), text).toBe("42883");
  });

  it("cannot read a row, a session value or any other column, nor write", async () => {
    const { rows } = await db.admin.query("SELECT attname FROM pg_attribute WHERE attrelid = 'attributions'::regclass AND attnum > 0 AND NOT attisdropped");
    expect(rows.length).toBeGreaterThan(10);
    for (const { attname } of rows) expect(await code(db.count.query(`SELECT ${attname} FROM attributions`)), attname).toBe("42501");
    for (const statement of ["SELECT 1 FROM attributions", "SELECT count(*) FROM attributions", "TABLE attributions", "COPY attributions TO STDOUT", "DELETE FROM attributions",
      "UPDATE attributions SET locale = 'en'", `SET ROLE ${S}_viewowner`, `ALTER FUNCTION visit_totals(integer) RENAME TO x`]) {
      expect(await code(db.count.query(statement)), statement).toBe("42501");
    }
    expect((await db.count.query("SELECT * FROM visit_totals(30)")).fields.map((f) => f.name)).toEqual(["day", "event", "product", "visits", "messages"]);
  });

  it("the report script prints these numbers and nothing about a visitor or an address", async () => {
    const { stdout, stderr } = await script(`${S}_count`);
    expect(stderr).toBe("");
    const today = await day(0);
    expect(stdout).toMatch(new RegExp(`^${today}  any event +3 visits +6 messages$`, "m"));
    expect(stdout).toMatch(new RegExp(`^${today}    store_outbound · lifeos +1 visits +1 messages$`, "m"));
    expect(stdout.match(/ visits /g)).toHaveLength(8);
    expect(stdout).not.toMatch(/https?:|postgres|[0-9a-f]{32}/);
    await db.admin.query("DELETE FROM attributions");
    expect((await script(`${S}_count`)).stdout).toContain("no visit stored");
  }, 90_000);
});

describe("everybody else", () => {
  it("is refused: the other logins, the owner of the table, a new login; the script then prints no number", async () => {
    for (const login of ["intake", "mail", "purge", "owner"] as const) expect(await code(db[login].query(TOTALS)), login).toBe("42501");
    await db.admin.query(`CREATE ROLE ${S}_other LOGIN; GRANT USAGE ON SCHEMA ${S} TO ${S}_other`);
    try {
      const url = new URL(testDatabaseUrl(S));
      url.pathname = `/${S}_db`;
      Object.assign(url, { username: `${S}_other`, password: "" });
      const other = new Client({ connectionString: url.toString() });
      await other.connect();
      expect(await code(other.query(`SELECT * FROM ${S}.visit_totals(30)`))).toBe("42501");
      await other.end();
    } finally {
      await db.admin.query(`DROP OWNED BY ${S}_other; DROP ROLE ${S}_other`);
    }
    await expect(script(`${S}_intake`)).rejects.toMatchObject({ code: 1, stdout: "", stderr: expect.stringContaining("42501") });
  }, 90_000);
});

describe("an error, never a number that is too small", () => {
  const policy = "yulalab_count_view_read";
  it.each([
    ["the rule that shows every row is gone", `DROP POLICY ${policy} ON attributions`],
    ["it shows only a part", `ALTER POLICY ${policy} ON attributions USING (locale = 'en')`],
    ["it is meant for another role", `ALTER POLICY ${policy} ON attributions TO ${S}_mail`],
    ["another rule takes rows away", `CREATE POLICY t_vt_less ON attributions AS RESTRICTIVE FOR SELECT TO PUBLIC USING (locale = 'en')`],
    ["the same for every kind of access", `CREATE POLICY t_vt_less ON attributions AS RESTRICTIVE FOR ALL TO ${S}_viewowner USING (locale = 'en')`],
    ["the right to one of the columns is gone", `REVOKE SELECT (session_id_hash) ON attributions FROM ${S}_viewowner`],
  ])("%s", async (_, change) => {
    const before = await rights();
    await db.admin.query(change);
    try {
      expect(await code(db.count.query(TOTALS))).toBe("42501");
    } finally {
      await db.admin.query(`DROP POLICY IF EXISTS ${policy} ON attributions; DROP POLICY IF EXISTS t_vt_less ON attributions;
        CREATE POLICY ${policy} ON attributions AS PERMISSIVE FOR SELECT TO ${S}_viewowner USING (true);
        GRANT SELECT (session_id_hash) ON attributions TO ${S}_viewowner`);
    }
    expect(await rights()).toBe(before);
    expect(await totals()).toEqual(await owner());
  });

  it("a rule that changes while the call is on its way, or since an older view of the data, is no way around it", async () => {
    const part = `ALTER POLICY ${policy} ON attributions USING (locale = 'en')`;
    const whole = `ALTER POLICY ${policy} ON attributions USING (true)`;
    const [reader, admin] = [await db.count.connect(), await db.admin.connect()];
    try {
      // The call waits for the change and has to see it.
      await admin.query(`BEGIN; ${part}`);
      const waiting = code(reader.query(TOTALS));
      await expect.poll(async () => (await db.admin.query("SELECT 1 FROM pg_stat_activity WHERE usename = $1 AND wait_event_type = 'Lock'", [`${S}_count`])).rowCount, { timeout: 5_000 }).toBe(1);
      await admin.query("COMMIT");
      expect(await waiting).toBe("42501");
      await admin.query(whole);
      // While a transaction has asked, the rule cannot change under it.
      await reader.query("BEGIN");
      const lines = (await reader.query(TOTALS)).rows;
      expect(await code(admin.query(`SET lock_timeout = '200ms'; ${part}`))).toBe("55P03");
      expect((await reader.query(TOTALS)).rows).toEqual(lines);
      await reader.query("COMMIT");
      for (const level of ["REPEATABLE READ", "SERIALIZABLE"]) {
        await reader.query(`BEGIN ISOLATION LEVEL ${level}`);
        expect(await code(reader.query(TOTALS)), level).toBe("25000");
        await reader.query("ROLLBACK");
      }
      await reader.query("BEGIN READ ONLY");
      expect((await reader.query(TOTALS)).rows).toEqual(lines);
      await reader.query("COMMIT");
    } finally {
      reader.release(true);
      admin.release(true);
      await db.admin.query(whole);
    }
    expect(await totals()).toEqual(await owner());
  }, 30_000);

  it("a visit stored after the transaction of the report began is counted: the site stores the start of the day", async () => {
    const reader = await db.count.connect();
    try {
      await reader.query("BEGIN");
      await reader.query("SELECT now()");
      await visit(9, 0);
      const lines = (await reader.query(TOTALS)).rows;
      expect(lines).toEqual(await owner());
      const today = await day(0);
      expect(Number(lines.find((r) => r.day === today && r.event === null)?.visits)).toBe(4); // three, and the new one
      await reader.query("ROLLBACK");
    } finally {
      reader.release(true);
    }
  });

  it("a call over midnight in Istanbul is refused: the function asks for the day again after it has counted", async () => {
    // The clock of the server cannot be moved. The same text with a day that ends at once stands for it.
    const { rows } = await db.admin.query("SELECT prosrc FROM pg_proc WHERE oid = 'visit_totals(integer)'::regprocedure");
    const text = rows[0].prosrc as string;
    const last = "(clock_timestamp() AT TIME ZONE 'Europe/Istanbul')::date <>";
    expect(text.split(last)).toHaveLength(2);
    expect(text.indexOf(last)).toBeGreaterThan(text.indexOf("RETURN QUERY"));
    const later = text.replace("clock_timestamp()", "(clock_timestamp() + interval '1 day')").replaceAll("visit_totals.days", "t_vt_later.days");
    await db.admin.query(`CREATE FUNCTION t_vt_later(days integer) RETURNS TABLE (day date, event text, product text, visits bigint, messages bigint) LANGUAGE plpgsql AS $later$${later}$later$`);
    try {
      expect(await code(db.admin.query("SELECT * FROM t_vt_later(30)"))).toBe("25000");
    } finally {
      await db.admin.query("DROP FUNCTION t_vt_later(integer)");
    }
  });

  it("after 0020 ran again the report stops, until 0024 runs again (the whole way of the header of 0025)", async () => {
    await db.apply(migrationText("0020_narrow_database_rights.sql"));
    expect(await code(db.count.query(TOTALS))).toBe("42501");
    await expect(script(`${S}_count`)).rejects.toMatchObject({ code: 1, stdout: "", stderr: expect.stringContaining("42501") });
    for (const file of ["0017_manual_purge_send_marker.sql", "0018_purge_ended_gate_rows.sql", "0021_mail_quota_hours.sql", "0022_field_speed_counts.sql",
      "0023_data_request_functions.sql", "0024_visit_totals.sql", "0025_data_request_proofs.sql"]) await db.apply(migrationText(file));
    expect(await totals()).toEqual(await owner());
  }, 90_000);
});

describe("applying and taking back", () => {
  it("runs again without a change; its written rollback leaves nothing; the report then says that the file is missing", async () => {
    const applied = await rights();
    await db.apply(MIGRATION);
    expect(await rights()).toBe(applied);
    expect(ROLLBACK.split("\n")).toHaveLength(3);
    await db.apply(ROLLBACK);
    const before = await rights();
    expect(before).not.toMatch(/visit_totals|attributions (created_at|event_name|product_slug|session_id_hash) t_vt_viewowner/);
    await expect(script(`${S}_count`)).rejects.toMatchObject({ code: 1, stdout: "", stderr: expect.stringContaining("migration 0024 is missing") });
    await db.apply(MIGRATION);
    expect(await rights()).toBe(applied);
  }, 90_000);

  it("the site goes on writing while it runs, and it runs while the site writes", async () => {
    const site = await db.admin.connect();
    try {
      await site.query("BEGIN; UPDATE attributions SET locale = 'en'");
      await db.apply(MIGRATION);
      await site.query("COMMIT");
    } finally {
      site.release(true);
    }
  });

  it("stops with nothing changed: a missing 0023, a wrong or missing role, an owner with a login or a member, a busy change, no transaction", async () => {
    const applied = await rights();
    const wrong = (sql: string, message: string) => expect(db.apply(sql), message).rejects.toThrow(message);
    const role = (name: string, value: string) => `SELECT set_config('yulalab.${name}_role', '${value}', true); ${MIGRATION}`;
    await wrong(`DROP FUNCTION verify_data_request(text); ${MIGRATION}`, "apply 0023 before 0024");
    await wrong(role("count", `${S}_mail`), "does not name the role");
    await wrong(role("view_owner", `${S}_mail`), "does not name the role");
    await wrong(role("purge", `${S}_nobody`), "must name existing roles");
    await wrong(role("count", ""), "must name existing roles");
    for (const column of ["page_path", "id"]) await wrong(`GRANT SELECT (${column}) ON attributions TO ${S}_viewowner; ${MIGRATION}`, "reads more of attributions than it needs");
    await wrong(`GRANT SELECT (locale) ON attributions TO ${S}_count; ${MIGRATION}`, "the count role holds a right on attributions");
    await wrong(`DROP POLICY yulalab_count_view_read ON attributions; ${MIGRATION}`, "the row rules visit_totals() relies on");
    await db.admin.query(`ALTER ROLE ${S}_viewowner LOGIN`);
    await wrong(MIGRATION, "must have no login").finally(() => db.admin.query(`ALTER ROLE ${S}_viewowner NOLOGIN`));
    for (const login of ["intake", "mail", "purge", "count"]) {
      await db.admin.query(`GRANT ${S}_viewowner TO ${S}_${login} WITH INHERIT FALSE, SET TRUE`);
      await wrong(MIGRATION, "must have no login").finally(() => db.admin.query(`REVOKE ${S}_viewowner FROM ${S}_${login}`));
    }
    const other = await db.admin.connect();
    try {
      await other.query("BEGIN; LOCK TABLE attributions IN SHARE UPDATE EXCLUSIVE MODE");
      await wrong(MIGRATION, "lock timeout");
    } finally {
      other.release(true);
    }
    // Statement by statement, as psql sends the file without --single-transaction.
    const alone = await db.owner.connect();
    try {
      for (const [name, value] of Object.entries({ intake: "intake", mail: "mail", purge: "purge", count: "count", view_owner: "viewowner" })) {
        await alone.query("SELECT set_config($1, $2, false)", [`yulalab.${name}_role`, `${S}_${value}`]);
      }
      const [first, second] = [MIGRATION.indexOf("SELECT set_config("), MIGRATION.indexOf("DO $mig$")];
      await alone.query(MIGRATION.slice(first, second));
      await expect(alone.query(MIGRATION.slice(second, MIGRATION.indexOf("$mig$;", second) + 6))).rejects.toThrow("run 0024 in one transaction");
    } finally {
      alone.release(true);
    }
    expect(await rights()).toBe(applied);
  }, 60_000);
});
