import { execFile } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { PoolClient } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { testDatabaseUrl } from "./helpers/attribution-db";
import { migrationText, openRoleDatabase, type RoleDatabase } from "./helpers/role-database";

/**
 * YL-074: the count sees every row that is due, says how old they are, and cannot be mistaken for a zero when it sees nothing.
 * The real roles on a database of its own, row security forced. Migration 0026 (purge_due_ages), read-count-visibility.sql, the
 * report script and the steps of purge-count.yml are the real files. That the count role can write nothing at all is tried
 * right by right in tests/db-role-matrix.test.ts and tests/db-effective-rights.test.ts.
 */
const SCHEMA = "t_pda";
vi.setConfig({ testTimeout: 60_000 }); // several start tsx or psql more than once
const ROOT = path.resolve(import.meta.dirname, "..");
const AGES = migrationText("0026_purge_due_ages.sql");
const TABLES = ["attributions", "data_request_proofs", "data_requests", "event_outbox", "field_speed_counts", "leads", "mail_quota_hours", "request_gate_buckets", "request_gate_salts"];
const STEPS = ["today", "days_1_6", "days_7_29", "days_30_89", "days_90_364", "days_365_up"] as const;
type Row = { target: string; affected: number | null; oldest_days: number | null; without_date: number } & Record<(typeof STEPS)[number], number>;

let db: RoleDatabase;
beforeAll(async () => {
  db = await openRoleDatabase(SCHEMA);
  // The pool here keeps one of the role's two connections, and psql leaves before the server has ended its session: the next one could be refused.
  await db.admin.query(`ALTER ROLE ${db.role.count} CONNECTION LIMIT 8`);
}, 180_000);
afterAll(async () => {
  await db?.close();
});

const ALL_AGES = `SELECT target, affected::int, oldest_days, ${STEPS.map((s) => `${s}::int`).join(", ")}, without_date::int FROM ${SCHEMA}.purge_due_ages ORDER BY target`;
const byTarget = (rows: Row[]) => Object.fromEntries(rows.map((row) => [row.target, row]));
const readAges = async (client: { query: PoolClient["query"] } = db.count as never) => byTarget((await client.query<Row>(ALL_AGES)).rows);

/** One transaction, so that now() stands still: "on the limit" is the limit to the microsecond. Never committed. */
async function frozen<T>(run: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await db.admin.connect();
  try {
    await client.query("BEGIN");
    return await run(client);
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    client.release(true);
  }
}
const as = (client: PoolClient, role: string) => client.query(`SET LOCAL ROLE ${role}`);

/** Made-up rows that fall due at `due` (SQL). The triggers that set the dates are off while they are written; the checks are not. */
const HEX = "md5(random()::text) || md5(random()::text)";
const request = (state: string, columns: string, values: string) =>
  `INSERT INTO data_requests (email, request_type, verification_state, ${columns}) VALUES ('made-up@example.test', 'delete', '${state}', ${values}) RETURNING id`;
const pending = (columns: string, values: string, created: string) => `WITH r AS (${request("pending",
  `created_at, purge_at, verification_token_hash, verification_token_key_id, ${columns}`, `${created}, now() + interval '20 days', ${HEX}, 'k1', ${values}`)})
  INSERT INTO event_outbox (event_type, aggregate_id, payload_json, created_at, purge_at) SELECT 'data_request_verification', id, '{}', ${created}, now() + interval '20 days' FROM r`;
const ROWS: Record<string, (due: string) => string[]> = {
  attributions: (due) => [`INSERT INTO attributions (event_version, session_id_hash, event_name, locale, page_path, created_at, purge_at)
    VALUES (1, repeat('f', 64), 'home_primary_cta', 'tr', '/tr', ${due} - interval '30 days', ${due})`],
  leads: (due) => [`INSERT INTO leads (name, email, intent, message, locale, dedupe_key, created_at, retention_until)
    VALUES ('Made Up', 'made-up@example.test', 'studio', 'x', 'tr', ${HEX}, ${due} - interval '180 days', ${due})`],
  // A link that was never sent and one that was: each is closed when its own time ends.
  data_requests_expired: (due) => [
    pending("verification_queue_expires_at", due, `${due} - interval '2 days'`),
    pending("verification_queue_expires_at, verification_sent_at, verification_expires_at", `now() + interval '9 days', ${due} - interval '1 day', ${due}`, `${due} - interval '2 days'`),
  ],
  // An old request, one that was completed, and one that was proven but never completed (90 days at the most).
  data_requests_deleted: (due) => [
    request("expired", "created_at, purge_at", `${due} - interval '30 days', ${due}`),
    request("verified", "created_at, completed_at, purge_at", `${due} - interval '30 days', ${due} - interval '20 days', ${due}`),
    request("verified", "created_at, purge_at", `${due} - interval '90 days', ${due} - interval '60 days'`),
  ],
  event_outbox: (due) => [`INSERT INTO event_outbox (event_type, aggregate_id, payload_json, created_at, purge_at)
    VALUES ('lead_receipt', gen_random_uuid(), '{}', ${due} - interval '30 days', ${due})`],
  request_gate_buckets: (due) => [`INSERT INTO request_gate_buckets (key, scope, window_start, hits, expires_at)
    VALUES (${HEX}, 'probe', ${due} - interval '75 minutes', 1, ${due} - interval '15 minutes')`],
};
const HOUR = "date_trunc('hour', now(), 'UTC')";
const TODAY = "(now() AT TIME ZONE 'UTC')::date";
const WEEK = "date_trunc('week', now() AT TIME ZONE 'UTC')::date";
async function add(client: PoolClient, statements: string[]) {
  await client.query("SET LOCAL session_replication_role = replica");
  for (const sql of statements) await client.query(sql);
  await client.query("SET LOCAL session_replication_role = origin");
}
/** Rows a microsecond before, on and a microsecond after their limit; for the tables that know only hours, days or weeks, the nearest ones. */
const AROUND = Object.values(ROWS).flatMap((make) => ["now() - interval '1 microsecond'", "now()", "now() + interval '1 microsecond'"].flatMap(make)).concat(
  `INSERT INTO request_gate_salts (day, salt) SELECT ${TODAY} - d, decode(repeat('ab', 32), 'hex') FROM unnest(ARRAY[0, 1, 2, 3]) d`,
  `INSERT INTO mail_quota_hours (hour, staff) SELECT ${HOUR} - h * interval '1 hour', 1 FROM unnest(ARRAY[0, 1487, 1488, 1489]) h`,
  `INSERT INTO field_speed_counts SELECT ${WEEK} - 7 * w, 'phone', 'home', 'lcp', 1300, 5 FROM unnest(ARRAY[0, 12, 13, 14, 15]) w`,
  // Three years to the day: one closed a day later stays, one closed on the day or before goes.
  `INSERT INTO data_request_proofs (request_number, closed_on, result) SELECT gen_random_uuid(), (${TODAY} - interval '3 years')::date + d, 'fulfilled' FROM unnest(ARRAY[-1, 0, 1]) d`,
);
const tableCounts = async (client: PoolClient) =>
  (await client.query(`SELECT ${TABLES.map((t) => `(SELECT count(*)::int FROM ${t}) AS ${t}`).join(", ")}`)).rows[0] as Record<string, number>;

describe("the count sees every row that is due", () => {
  it("before, on and after the limit of every table: the same rows the owner of the server sees, and the ones a deletion takes", async () => {
    await frozen(async (client) => {
      await add(client, AROUND);
      const weeks = (await client.query(`SELECT count(*)::int AS n FROM field_speed_counts WHERE ${TODAY} - week > 91`)).rows[0].n as number;
      const due = {
        attributions: 2, leads: 2, data_requests_expired: 4, data_requests_deleted: 6, event_outbox: 2,
        request_gate_buckets: 2, request_gate_salts: 2, mail_quota_hours: 2, field_speed_counts: weeks, data_request_proofs: 2,
      };
      expect(weeks).toBeGreaterThanOrEqual(2);
      const before = await tableCounts(client);
      expect(before, "row security hides nothing from this reader").toMatchObject({ attributions: 3, leads: 3, data_requests: 15, event_outbox: 9, request_gate_buckets: 3 });

      await as(client, db.role.count);
      const seen = await readAges(client);
      expect(Object.fromEntries(Object.entries(seen).map(([target, row]) => [target, row.affected]))).toMatchObject(due);

      await client.query("RESET ROLE");
      await as(client, db.role.purge);
      const deleted = (await client.query("SELECT target, affected::int AS n FROM purge_expired(false, now())")).rows as { target: string; n: number }[];
      expect(Object.fromEntries(deleted.map((row) => [row.target, row.n]))).toEqual(Object.fromEntries(Object.entries(seen).map(([target, row]) => [target, row.affected])));
      await client.query("RESET ROLE");
      const after = await tableCounts(client);
      const gone = Object.fromEntries(TABLES.map((table) => [table, before[table] - after[table]]));
      expect(gone).toEqual({
        attributions: 2, leads: 2, data_requests: 6, event_outbox: 2, request_gate_buckets: 2, request_gate_salts: 2, mail_quota_hours: 2, field_speed_counts: weeks, data_request_proofs: 2,
      }); // the closed links are no deleted rows
    });
  });

  it("a mail goes with its request and is counted once; one that is leaving now is not due; a request without a date is named", async () => {
    await frozen(async (client) => {
      const old = "now() - interval '3 days'";
      await add(client, [
        `WITH r AS (${request("expired", "created_at, purge_at", `now() - interval '40 days', ${old}`)}) INSERT INTO event_outbox (event_type, aggregate_id, payload_json, created_at, purge_at)
           SELECT 'data_request_verification', id, '{}', now() - interval '40 days', ${old} FROM r`,
        `INSERT INTO event_outbox (event_type, aggregate_id, payload_json, created_at, purge_at, send_started_at)
           VALUES ('lead_receipt', gen_random_uuid(), '{}', now() - interval '40 days', ${old}, now() - interval '1 minute')`,
        request("expired", "created_at", "now() - interval '900 days'"),
      ]);
      await as(client, db.role.count);
      const seen = await readAges(client);
      expect(seen.data_requests_deleted).toMatchObject({ affected: 1, oldest_days: 3, days_1_6: 1, without_date: 1 });
      expect(seen.event_outbox).toMatchObject({ affected: 0, oldest_days: null, without_date: 0 });
    });
  });

  it("the ages: whole UTC days in fixed steps, whatever the hour of the row or the time zone of the reader", async () => {
    await frozen(async (client) => {
      const midnight = `(${TODAY}::timestamp AT TIME ZONE 'UTC')`;
      const edges = [1, 6, 7, 29, 30, 89, 90, 364, 365, 4000];
      await add(client, [
        ...ROWS.leads(midnight),
        ...edges.flatMap((day) => [`${midnight} - interval '${day} days'`, `${midnight} - interval '${day - 1} days' - interval '1 microsecond'`]).flatMap(ROWS.leads),
        `INSERT INTO leads (name, email, intent, message, locale, dedupe_key, created_at, retention_until) VALUES ('Made Up', 'made-up@example.test', 'studio', 'x', 'tr', ${HEX}, '-infinity', '0044-03-15 BC')`,
      ]);
      await as(client, db.role.count);
      for (const zone of ["UTC", "Pacific/Kiritimati", "Etc/GMT+12", "Europe/Istanbul"]) {
        await client.query(`SET LOCAL TimeZone = '${zone}'`);
        const { leads } = await readAges(client);
        expect(leads, zone).toMatchObject({ affected: 22, today: 1, days_1_6: 4, days_7_29: 4, days_30_89: 4, days_90_364: 4, days_365_up: 5 });
        expect(leads.oldest_days, zone).toBeGreaterThan(40_000); // before 1900 every date counts as 1900
      }
    });
  });

  it("an empty table is a zero, with a line of its own", async () => {
    const seen = await readAges();
    expect(Object.keys(seen)).toEqual(expect.arrayContaining([...TABLES.filter((t) => t !== "data_requests"), "data_requests_deleted", "data_requests_expired"]));
    for (const row of Object.values(seen)) {
      expect(row).toEqual({ target: row.target, affected: 0, oldest_days: null, without_date: 0, ...Object.fromEntries(STEPS.map((step) => [step, 0])) });
    }
  });
});

const url = (role: "count" | "purge" = "count") => {
  const parsed = new URL(testDatabaseUrl(SCHEMA));
  Object.assign(parsed, { pathname: `/${SCHEMA}_db`, username: db.role[role], password: "" });
  parsed.searchParams.delete("options");
  return parsed.toString();
};
type Ran = { code: number; stdout: string; stderr: string };
const ran = (file: string, args: string[], env: Record<string, string>): Promise<Ran> =>
  promisify(execFile)(file, args, { cwd: ROOT, env: { PATH: process.env.PATH, ...env } as never }).then(
    ({ stdout, stderr }) => ({ code: 0, stdout, stderr }), (e: Ran) => ({ code: e.code, stdout: e.stdout, stderr: e.stderr }));
const script = (env: Record<string, string> = {}) =>
  ran(path.join(ROOT, "node_modules/.bin/tsx"), ["scripts/ops/purge-count-report.ts"], { YULA_COUNT_DATABASE_URL: url(), YULA_DATABASE_SCHEMA: SCHEMA, ...env });

const workflow = readFileSync(path.join(ROOT, ".github/workflows/purge-count.yml"), "utf8");
/** The real shell text of the last step of a workflow. */
const lastStep = (text: string) => text.slice(text.lastIndexOf("run: |\n") + 7).split("\n").map((line) => line.replace(/^ {8}/, "")).join("\n");
const countStep = lastStep(workflow);
const purgeStep = lastStep(readFileSync(path.join(ROOT, ".github/workflows/purge-db.yml"), "utf8"));
/** What a job shows: log, messages and summary. */
async function job(env: Record<string, string> = {}, step = countStep) {
  const temp = mkdtempSync(path.join(tmpdir(), "t_pda-"));
  try {
    const summary = path.join(temp, "summary");
    writeFileSync(summary, "");
    // The test server speaks no TLS. That the job itself always checks the server: tests/database-certificate.test.ts.
    writeFileSync(path.join(temp, "yula-database-ca.crt"), "");
    const { code, stdout, stderr } = await ran("bash", ["-c", step], { DATABASE_URL: url(), SCHEMA, GITHUB_STEP_SUMMARY: summary, RUNNER_TEMP: temp, PGSSLMODE: "disable", ...env });
    return { code, shown: stdout + stderr, summary: readFileSync(summary, "utf8") };
  } finally {
    rmSync(temp, { recursive: true });
  }
}
/** The tables the database has a period for: the ones above, and those of later migrations. */
const states = async () => Object.fromEntries((await db.count.query(`SET search_path TO ${SCHEMA}; ${readFileSync(path.join(ROOT, "db/operations/read-count-visibility.sql"), "utf8")}`) as never as { rows: { table_name: string; state: string }[] }[])[1]
  .rows.map((row) => [row.table_name, row.state]));

/** An age is a whole UTC day: a row written just before midnight and read just after is a day older. Then the test runs again. */
async function withinOneDay(run: () => Promise<void>) {
  const day = async () => (await db.admin.query(`SELECT ${TODAY}::text AS day`)).rows[0].day as string;
  const start = await day();
  try {
    await run();
  } catch (error) {
    if ((await day()) === start) throw error;
    await run();
  }
}

/** Rows that stay, for a login of its own to read. */
async function commit(statements: string[]) {
  const client = await db.admin.connect();
  try {
    await client.query("BEGIN");
    await client.query(`TRUNCATE ${TABLES.join(", ")} CASCADE`);
    await add(client, statements);
    await client.query("COMMIT");
  } finally {
    client.release(true);
  }
}

describe("zero, not readable and missing are three answers", () => {
  beforeEach(() => commit(Object.values(ROWS).flatMap((make) => make("now() - interval '10 days'"))));

  const viewOwner = `${SCHEMA}_viewowner`;
  const hides = (role: string) => `CREATE POLICY t_narrow ON leads AS RESTRICTIVE FOR SELECT TO ${role} USING (retention_until > now())`;
  const FAULTS: [string, string, string, string, string][] = [
    ...TABLES.map((table): [string, string, string, string, string] => [`no row rule for the reader on ${table}`, table, "not readable",
      `DROP POLICY yulalab_count_view_read ON ${table}`, `CREATE POLICY yulalab_count_view_read ON ${table} FOR SELECT TO ${viewOwner} USING (true)`]),
    ["a row rule that shows a part", "leads", "not readable", `ALTER POLICY yulalab_count_view_read ON leads USING (retention_until > now() - interval '1 day')`, "ALTER POLICY yulalab_count_view_read ON leads USING (true)"],
    ["a second rule that hides rows", "leads", "not readable", hides(viewOwner), "DROP POLICY t_narrow ON leads"],
    ["a second rule, for a role the reader belongs to", "leads", "not readable",
      `CREATE ROLE t_pda_group; GRANT t_pda_group TO ${viewOwner} WITH INHERIT TRUE; ${hides("t_pda_group")}`, "DROP POLICY t_narrow ON leads; DROP ROLE t_pda_group"],
    ["no right on a column", "attributions", "not readable", `REVOKE SELECT ON attributions FROM ${viewOwner}; REVOKE SELECT (purge_at) ON attributions FROM ${viewOwner}`, `GRANT SELECT (purge_at) ON attributions TO ${viewOwner}`],
    ["a table under another name", "request_gate_salts", "missing", "ALTER TABLE request_gate_salts RENAME TO t_elsewhere", "ALTER TABLE t_elsewhere RENAME TO request_gate_salts"],
  ];

  it.each(FAULTS)("%s: named, no number from the script, red job", async (_, table, state, breakIt, repair) => {
    await db.admin.query(breakIt);
    try {
      expect(await states()).toMatchObject({ [table]: state });
      const [mine, public_] = [await script(), await job()];
      expect([mine.code, public_.code]).toEqual([1, 1]);
      expect(mine.stdout).toMatch(new RegExp(`^${table} +${state.toUpperCase()}$`, "m"));
      expect(mine.stdout).toContain("This is not a zero.");
      expect(mine.stdout).not.toMatch(/\b\d+\b|A deletion now/);
      expect(public_.summary).toContain(`- ${table} | ${state}\n`);
      expect(public_.shown).toContain("::error::A table with a period cannot be counted.");
      expect(public_.shown).not.toContain("The numbers are not shown");
    } finally {
      await db.admin.query(repair);
    }
    expect(new Set(Object.values(await states()))).toEqual(new Set(["readable"]));
  });

  it("why the check is needed: without the row rule the count itself says zero and no error", async () => {
    await db.admin.query("DROP POLICY yulalab_count_view_read ON leads");
    try {
      expect((await readAges()).leads.affected).toBe(0);
    } finally {
      await db.admin.query(`CREATE POLICY yulalab_count_view_read ON leads FOR SELECT TO ${viewOwner} USING (true)`);
    }
    expect((await readAges()).leads.affected).toBe(1);
  });

  it("without the views nothing is readable", async () => {
    await db.admin.query(`REVOKE SELECT ON purge_due_ages FROM ${db.role.count}`);
    try {
      expect(new Set(Object.values(await states()))).toEqual(new Set(["not readable"]));
      expect([(await script()).code, (await job()).code]).toEqual([1, 1]);
    } finally {
      await db.admin.query(`GRANT SELECT ON purge_due_ages TO ${db.role.count}`);
    }
  });

  it("the script shows the numbers and the ages, nothing of a row, and changes nothing", () => withinOneDay(async () => {
    await commit(Object.values(ROWS).flatMap((make) => make("now() - interval '10 days'")));
    await db.admin.query(`INSERT INTO request_gate_salts (day, salt) VALUES (${TODAY} - 402, decode(repeat('ab', 32), 'hex'))`);
    const before = (await db.admin.query(`SELECT ${TABLES.map((t) => `(SELECT md5(string_agg(x::text, ',' ORDER BY x::text)) FROM ${t} x) AS ${t}`).join(", ")}`)).rows;
    const { code, stdout, stderr } = await script();
    expect([code, stderr]).toEqual([0, ""]);
    const lines = Object.fromEntries(stdout.split("\n").map((line) => line.trim().split(/ {2,}/)).map(([target, ...rest]) => [target, rest]));
    expect(lines.due).toEqual(["oldest", "today", "1-6 d", "7-29 d", "30-89 d", "90-364 d", "365+ d", "no date"]);
    expect(lines.leads).toEqual(["1", "10 d", "0", "0", "1", "0", "0", "0", "0"]);
    expect(lines.data_requests_deleted).toEqual(["3", "10 d", "0", "0", "3", "0", "0", "0", "0"]);
    expect(lines.request_gate_salts).toEqual(["1", "400 d", "0", "0", "0", "0", "0", "1", "0"]);
    expect(lines.mail_quota_hours).toEqual(["0", "-", "0", "0", "0", "0", "0", "0", "0"]);
    expect(stdout).toContain("A deletion now would take 8 rows, and what belongs to them"); // the two closed links are not among them
    expect(stdout).not.toMatch(/made-up|Made Up|@|[0-9a-f]{8}-[0-9a-f]{4}/);
    expect((await db.admin.query(`SELECT ${TABLES.map((t) => `(SELECT md5(string_agg(x::text, ',' ORDER BY x::text)) FROM ${t} x) AS ${t}`).join(", ")}`)).rows).toEqual(before);
  }));

  it("the script says zero only when every table was read; no address, no login and no error text otherwise", async () => {
    await commit([]);
    expect((await script()).stdout).toContain("A deletion now would take 0 rows. ZERO: every table was read.");
    const wrong = new URL(url());
    wrong.username = "t_pda_nobody";
    for (const env of [{ YULA_COUNT_DATABASE_URL: wrong.toString() }, { YULA_COUNT_DATABASE_URL: "" }, { YULA_DATABASE_SCHEMA: "x y" }] as Record<string, string>[]) {
      const { code, stdout, stderr } = await script(env);
      expect([code, stdout]).toEqual([1, ""]);
      expect(stderr).toMatch(/^NO RESULT, this is not a zero: \w+ [\w-]+\n$/);
    }
    // An address that gives up the check of the server is refused before anything is sent; .invalid never resolves.
    for (const part of ["sslmode=disable", "sslmode=no-verify", "sslmode=require&sslmode=prefer", "uselibpqcompat=true&sslmode=require", "ssl=0", "host=127.0.0.1"]) {
      expect((await script({ YULA_COUNT_DATABASE_URL: `postgres://nobody@db.invalid/x?${part}` })).stderr, part).toBe("NO RESULT, this is not a zero: RangeError no-code\n");
    }
    expect((await script({ YULA_COUNT_DATABASE_URL: "postgres://nobody@localhost/x?host=db.invalid" })).stderr).toBe("NO RESULT, this is not a zero: RangeError no-code\n");
    expect((await script({ YULA_COUNT_DATABASE_URL: "postgres://nobody@db.invalid/x?sslmode=verify-full" })).stderr).not.toContain("RangeError");
  });
});

describe("the public job", () => {
  it("shows one word per table and no number, whatever is due", async () => {
    await commit(Array.from({ length: 7 }, () => Object.values(ROWS).flatMap((make) => make("now() - interval '50 days'"))).flat());
    const full = await job();
    await commit([]);
    const empty = await job();
    const text = `${Object.keys(await states()).map((table) => `- ${table} | readable\n`).join("")}Every table with a period can be counted. The numbers are not shown here.\n`;
    expect(full).toEqual({ code: 0, shown: text, summary: text });
    expect(empty).toEqual(full);
    for (const table of TABLES) expect(text).toContain(`- ${table} |`);
  });

  it("is red without an answer, and hides server, login and message", async () => {
    const wrong = new URL(url());
    wrong.username = "t_pda_nobody";
    for (const env of [{ DATABASE_URL: wrong.toString() }, { SCHEMA: "t_pda_none" }] as Record<string, string>[]) {
      const { code, shown, summary } = await job(env);
      expect([code, summary]).toEqual([1, ""]);
      expect(shown).toMatch(/^::error::purge-count got (no answer from the database|an answer it does not know)[^\n]*\n$/);
    }
  });

  it("keeps no file and hands the address to its last step only", () => {
    expect(workflow).not.toMatch(/upload-artifact|actions\/cache/);
    expect(workflow.indexOf("DATABASE_URL: ${{ secrets")).toBeGreaterThan(workflow.lastIndexOf("- name: Look at every table"));
    for (const file of readdirSync(path.join(ROOT, ".github/workflows"))) {
      expect(readFileSync(path.join(ROOT, ".github/workflows", file), "utf8"), file).not.toContain("tsx scripts/ops/purge-count-report.ts");
    }
  });
});

describe("the deleting job", () => {
  const purge = (env: Record<string, string> = {}) => job({ DATABASE_URL: url("purge"), DRY_RUN: "true", ...env }, purgeStep);
  const due = () => commit(Array.from({ length: 7 }, () => Object.values(ROWS).flatMap((make) => make("now() - interval '50 days'"))).flat());
  const leads = async () => (await db.admin.query("SELECT count(*)::int AS n FROM leads")).rows[0].n as number;

  it("says that it worked and no number, whatever is due; only the real run deletes", async () => {
    const says = (words: string) => {
      const text = `${words} The numbers are not shown here: scripts/ops/purge-count-report.ts.\n`;
      return { code: 0, shown: text, summary: text };
    };
    const tried = says("The dry run worked: the database answered for every table. Nothing was deleted.");
    const deleted = says("The deletion ran to its end.");
    await due();
    expect(await purge()).toEqual(tried);
    expect(await leads()).toBe(7);
    expect(await purge({ DRY_RUN: "false" })).toEqual(deleted);
    expect(await leads()).toBe(0);
    expect(await purge()).toEqual(tried);
    expect(await purge({ DRY_RUN: "false" })).toEqual(deleted);
  });

  it("is red when the database refuses: nothing was deleted, and no message comes out", async () => {
    await due();
    const refused = { code: 1, shown: "::error::purge-db: the database refused (function missing, no right, or a time limit). Nothing was deleted.\n", summary: "" };
    for (const env of [{ SCHEMA: "t_pda_none" }, { DATABASE_URL: url("count") }] as Record<string, string>[]) {
      expect(await purge({ DRY_RUN: "false", ...env })).toEqual(refused);
    }
    expect(await leads()).toBe(7);
  });

  it("is red without an answer, and after a real run it does not claim to know what happened", async () => {
    const wrong = new URL(url());
    wrong.username = "t_pda_nobody";
    const env = { DATABASE_URL: wrong.toString() };
    const [dry, real] = [await purge(env), await purge({ ...env, DRY_RUN: "false" })];
    expect([dry.code, real.code, dry.summary, real.summary]).toEqual([1, 1, "", ""]);
    expect(dry.shown).toMatch(/^::error::purge-db got no answer [^\n]* nothing was deleted\.\n$/);
    expect(real.shown).toMatch(/^::error::purge-db got no answer [^\n]*Whether rows were deleted is NOT known[^\n]*\n$/);
    expect(dry.shown + real.shown).not.toMatch(/t_pda|127\.0\.0\.1|localhost|FATAL/);
  });
});

describe("a target that a later file adds", () => {
  const VIEW = (name: string) => `SELECT pg_get_viewdef('${SCHEMA}.${name}'::regclass) AS sql`;
  const replace = (name: string, sql: string) => db.admin.query(`CREATE OR REPLACE VIEW ${name} WITH (security_barrier = true) AS ${sql}`);

  /** A view as its file leaves it: owner, rights and marker. */
  const restore = async (sql: string, name: string) => {
    await db.admin.query(`CREATE VIEW ${name} WITH (security_barrier = true) AS ${sql.replace(/;\s*$/, "")}; ALTER VIEW ${name} OWNER TO ${db.role.viewowner};
      GRANT SELECT ON ${name} TO ${name === "purge_due_schedule" ? db.role.purge : db.role.count}; COMMENT ON VIEW ${name} IS '${marks[name]}'`);
  };
  let marks: Record<string, string>;
  beforeAll(async () => {
    const { rows } = await db.admin.query("SELECT relname, obj_description(oid, 'pg_class') AS mark FROM pg_class WHERE relname IN ('purge_due_schedule', 'purge_pending_counts')");
    marks = Object.fromEntries(rows.map((row) => [row.relname, row.mark]));
  });

  it("appears by itself in the numbers, the check and the job; in only one of the two views it makes both red", () => withinOneDay(async () => {
    await commit([]);
    const [schedule, counts] = [(await db.admin.query(VIEW("purge_due_schedule"))).rows[0].sql as string, (await db.admin.query(VIEW("purge_pending_counts"))).rows[0].sql as string];
    await db.admin.query(`CREATE TABLE t_later (ends timestamptz); ALTER TABLE t_later OWNER TO ${db.role.owner}; ALTER TABLE t_later ENABLE ROW LEVEL SECURITY; ALTER TABLE t_later FORCE ROW LEVEL SECURITY;
      GRANT SELECT ON t_later TO ${db.role.viewowner}; INSERT INTO t_later VALUES (now() - interval '8 days'), (now() + interval '1 day')`);
    try {
      await replace("purge_due_schedule", `${schedule.replace(/;\s*$/, "")} UNION ALL SELECT 't_later'::text, q.ends, NULL::timestamptz FROM t_later q`);
      expect(await states()).toMatchObject({ t_later: "not readable" }); // its row rule is missing
      await db.admin.query(`CREATE POLICY t_read ON t_later FOR SELECT TO ${db.role.viewowner} USING (true)`);
      expect(await states()).toMatchObject({ t_later: "not readable" }); // still forgotten in the count view
      expect((await readAges()).t_later).toMatchObject({ affected: null, days_7_29: 1 });

      await replace("purge_pending_counts", counts.replace("::text)) t(target)", "::text), ('t_later'::text)) t(target)"));
      expect(await states()).toMatchObject({ t_later: "readable" });
      expect((await readAges()).t_later).toMatchObject({ affected: 1, oldest_days: 8, days_7_29: 1 });
      expect((await script()).stdout).toMatch(/^t_later +1 +8 d /m);
      expect(await job()).toMatchObject({ code: 0, summary: expect.stringContaining("- t_later | readable\n") });

      // An earlier file ran again without the later one: the schedule has lost the target, the count still names it and says 0.
      await db.admin.query("DROP VIEW purge_due_ages, purge_pending_counts, purge_due_schedule");
      await restore(schedule, "purge_due_schedule");
      await restore(counts.replace("::text)) t(target)", "::text), ('t_later'::text)) t(target)"), "purge_pending_counts");
      await db.apply(AGES);
      expect((await readAges()).t_later).toMatchObject({ affected: 0 });
      expect(await states()).toMatchObject({ t_later: "not readable", leads: "readable" });
      const [mine, public_] = [await script(), await job()];
      expect([mine.code, public_.code]).toEqual([1, 1]);
      expect(mine.stdout).toMatch(/^t_later +NOT READABLE$/m);
      expect(public_.summary).toContain("- t_later | not readable\n");
    } finally {
      await db.admin.query("DROP VIEW purge_due_ages, purge_pending_counts, purge_due_schedule; DROP TABLE t_later");
      await restore(schedule, "purge_due_schedule");
      await restore(counts, "purge_pending_counts");
      await db.apply(AGES);
    }
    expect(new Set(Object.values(await states()))).toEqual(new Set(["readable"]));
  }));

  it("a total that is not the sum of its steps is no result", async () => {
    await commit([]);
    const ages = (await db.admin.query(VIEW("purge_due_ages"))).rows[0].sql as string;
    await replace("purge_due_ages", ages.replace("c.affected", "c.affected + 1 AS affected"));
    try {
      const [mine, public_] = [await script(), await job()];
      expect([mine.code, public_.code]).toEqual([1, 1]);
      expect(mine.stdout).toMatch(/^NO RESULT: the steps and the total do not agree \(attributions, /);
      expect(public_.shown).toContain("does not add up");
    } finally {
      await replace("purge_due_ages", ages);
    }
  });

  it("a table read through another view is not called readable: its rules would not be seen", async () => {
    const schedule = (await db.admin.query(VIEW("purge_due_schedule"))).rows[0].sql as string;
    await db.admin.query(`CREATE VIEW t_between AS SELECT retention_until FROM leads; ALTER VIEW t_between OWNER TO ${db.role.viewowner}`);
    try {
      await replace("purge_due_schedule", `${schedule.replace(/;\s*$/, "")} UNION ALL SELECT 'leads'::text, q.retention_until, NULL::timestamptz FROM t_between q`);
      expect(await states()).toMatchObject({ t_between: "not readable" });
    } finally {
      await replace("purge_due_schedule", schedule);
      await db.admin.query("DROP VIEW t_between");
    }
  });
});

describe("migration 0026 itself", () => {
  /** Everything but the new view: definitions, rights, rules, comments, memberships. */
  const others = async (from: RoleDatabase, schema: string) => (await from.admin.query(
    `SELECT string_agg(line, E'\\n' ORDER BY line COLLATE "C") AS all FROM (
       SELECT concat_ws(' ', relname, relowner::regrole, relacl, relrowsecurity, relforcerowsecurity, reloptions, obj_description(oid, 'pg_class'), CASE WHEN relkind = 'v' THEN pg_get_viewdef(oid) END) AS line
         FROM pg_class WHERE relnamespace = $1::regnamespace AND relname <> 'purge_due_ages'
       UNION ALL SELECT concat_ws(' ', attrelid::regclass, attname, attacl) FROM pg_attribute WHERE attacl IS NOT NULL
       UNION ALL SELECT concat_ws(' ', polrelid::regclass, polname, polcmd, polroles::regrole[], pg_get_expr(polqual, polrelid)) FROM pg_policy
       UNION ALL SELECT concat_ws(' ', oid::regprocedure, proacl, prosrc) FROM pg_proc WHERE pronamespace = $1::regnamespace
       UNION ALL SELECT concat_ws(' ', roleid::regrole, member::regrole, admin_option, inherit_option, set_option) FROM pg_auth_members WHERE roleid = $2::regrole
       UNION ALL SELECT nspacl::text FROM pg_namespace WHERE oid = $1::regnamespace) x`, [schema, from.role.viewowner])).rows[0].all as string;

  it("adds one view and changes nothing else; again without a change; its rollback leaves nothing", async () => {
    const before = await others(db, SCHEMA);
    await db.apply(AGES);
    expect(await others(db, SCHEMA)).toBe(before);
    await db.admin.query("DROP VIEW purge_due_ages");
    await db.apply(AGES);
    expect(await others(db, SCHEMA)).toBe(before);
    expect((await db.admin.query("SELECT DISTINCT acl.grantee::regrole::text AS who, acl.privilege_type AS what FROM pg_class c, aclexplode(c.relacl) acl WHERE c.relname = 'purge_due_ages' AND acl.grantee <> c.relowner")).rows)
      .toEqual([{ who: db.role.count, what: "SELECT" }]);
    for (const pool of [db.intake, db.mail, db.purge, db.owner]) await expect(pool.query("SELECT 1 FROM purge_due_ages")).rejects.toMatchObject({ code: "42501" });
    await expect(db.count.query("DELETE FROM purge_due_ages")).rejects.toMatchObject({ code: expect.stringMatching(/^(42501|55000)$/) });
  });

  it("takes back what a default of the database would give to others", async () => {
    await db.admin.query(`DROP VIEW purge_due_ages; ALTER DEFAULT PRIVILEGES FOR ROLE ${db.role.viewowner} IN SCHEMA ${SCHEMA} GRANT SELECT ON TABLES TO PUBLIC, ${db.role.mail}`);
    try {
      await db.apply(AGES);
      await expect(db.mail.query("SELECT 1 FROM purge_due_ages")).rejects.toMatchObject({ code: "42501" });
    } finally {
      await db.admin.query(`ALTER DEFAULT PRIVILEGES FOR ROLE ${db.role.viewowner} IN SCHEMA ${SCHEMA} REVOKE SELECT ON TABLES FROM PUBLIC, ${db.role.mail}`);
    }
  });

  it("stops with nothing changed on a wrong role, a foreign view, a wider right or without one transaction", async () => {
    const before = await others(db, SCHEMA);
    const set = (name: string, value: string) => `SELECT set_config('yulalab.${name}', '${value}', true);`;
    for (const [sql, message] of [
      [`${set("count_role", db.role.mail)} ${AGES}`, "does not name the role of 0008"],
      [`${set("count_role", db.role.purge)} ${AGES}`, "does not name the role of 0008"],
      [`${set("view_owner_role", db.role.intake)} ${AGES}`, "does not name the role of 0008"],
      [`${set("count_role", "")} ${AGES}`, "must name existing roles"],
      [`${AGES}; SELECT 1 / 0`, "division by zero"],
    ]) await expect(db.apply(sql), message).rejects.toThrow(message);
    await db.admin.query(`GRANT CREATE ON SCHEMA ${SCHEMA} TO ${db.role.count}`);
    await expect(db.apply(AGES)).rejects.toThrow("can do more than before");
    await db.admin.query(`REVOKE CREATE ON SCHEMA ${SCHEMA} FROM ${db.role.count}`);
    await db.admin.query("COMMENT ON VIEW purge_due_ages IS 'something else'");
    await expect(db.apply(AGES)).rejects.toThrow("is not the view of 0026");
    await db.admin.query("COMMENT ON VIEW purge_due_ages IS 'yulalab:migration=0026:purge-due-ages'");
    const client = await db.owner.connect();
    try {
      await client.query("SELECT set_config('yulalab.one_transaction_0026', 'on', true)");
      await expect(client.query(AGES.slice(AGES.indexOf("DO $mig$")))).rejects.toThrow("in one transaction");
    } finally {
      client.release(true);
    }
    expect(await others(db, SCHEMA)).toBe(before);
  });

  it("an earlier file that runs again behind it: red while the target of 0025 is lost, right again with 0025, without 0026 running again", async () => {
    await commit([`INSERT INTO data_request_proofs (request_number, closed_on, result) VALUES (gen_random_uuid(), (${TODAY} - interval '3 years')::date - 8, 'refused')`]);
    const proofs = async () => (await readAges()).data_request_proofs;
    const [before, was] = [await others(db, SCHEMA), await proofs()];
    expect(was).toMatchObject({ affected: 1, days_7_29: 1 });
    await db.apply(migrationText("0025_data_request_proofs.sql"));
    expect([await others(db, SCHEMA), await proofs()]).toEqual([before, was]);

    for (const file of ["0017_manual_purge_send_marker.sql", "0018_purge_ended_gate_rows.sql", "0021_mail_quota_hours.sql", "0022_field_speed_counts.sql"]) await db.apply(migrationText(file));
    expect((await proofs()).affected).toBe(0); // the false zero
    expect(await states()).toMatchObject({ data_request_proofs: "not readable", leads: "readable" });
    expect([(await script()).code, (await job()).code]).toEqual([1, 1]);

    await db.apply(migrationText("0025_data_request_proofs.sql"));
    expect(new Set(Object.values(await states()))).toEqual(new Set(["readable"]));
    expect(await proofs()).toEqual(was);
    expect((await script()).stdout).toMatch(/^data_request_proofs +1 +8 d /m);
  });

  it("needs 0017 and nothing after it: it applies there, and every later file still applies behind it", async () => {
    const early = await openRoleDatabase("t_pdb", "0016_purge_role_columns.sql");
    try {
      await expect(early.apply(AGES)).rejects.toThrow("apply 0017 before 0026");
      await early.apply(migrationText("0017_manual_purge_send_marker.sql"));
      await early.apply(AGES);
      expect((await early.count.query("SELECT target FROM purge_due_ages")).rowCount).toBe(7);
      const order = (JSON.parse(readFileSync(path.join(ROOT, "db/operations/migration-order.json"), "utf8")) as { order: { file: string }[] }).order.map((entry) => entry.file);
      for (const file of order.filter((name) => name > "0018" && !name.startsWith("0026"))) await early.apply(migrationText(file).replace(/^(BEGIN|COMMIT);$/gm, ""));
      const all = (await early.count.query("SELECT target FROM purge_due_ages ORDER BY 1")).rows;
      expect(all).toEqual((await db.count.query("SELECT target FROM purge_due_ages ORDER BY 1")).rows);
      await early.apply(AGES);
    } finally {
      await early.close();
    }
  }, 180_000);
});
