import { readFileSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { tolerateServerTermination } from "./helpers/pool-termination";
import { requireTestDatabaseUrl, testDatabaseUrl } from "./helpers/attribution-db";
import { retryOnDeadlockVictim } from "./helpers/psql-deadlock-retry";

/**
 * WEB-129: db/operations/read-live-state.sql reports, per migration file, whether a database already
 * carries it (uygulanmış / uygulanmamış / belirsiz). It is run by the founder against the live database;
 * this suite proves, on the CI PostgreSQL, that (1) the file can only read (statement shape, no write verb,
 * no personal-data table, and a real READ ONLY transaction that refuses a write), and (2) it reports the
 * three states that matter: an empty schema, the atomic runner only (0001-0004), and the full 0001 -> 0027
 * chain, plus the mixed state that must come out belirsiz.
 */
const ROOT = path.resolve(import.meta.dirname, "..");
const SCRIPT = path.join(ROOT, "db/operations/read-live-state.sql");
const APPLY_RUNNER = path.join(ROOT, "db/operations/apply-0001-0004-atomic.sql");
const read = (relative: string) => readFileSync(path.join(ROOT, relative), "utf8");
const DATABASE_URL = requireTestDatabaseUrl();

const order = JSON.parse(read("db/operations/migration-order.json")) as { order: { file: string }[] };
const FILES = order.order.map((entry) => entry.file);

// ---------------------------------------------------------------------------------------------------------
// 1. The file itself: text only
// ---------------------------------------------------------------------------------------------------------

/** The script with comments, psql meta-commands and string literals removed, split into SQL statements. */
function statementsOf(sql: string): string[] {
  const text = sql
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/--[^\n]*/g, "")
    .replace(/:"cur_schema"\./g, "")
    .replace(/\s*\\gset\b/g, ";") // \gset ends the query it follows
    .replace(/^\\.*$/gm, "") // \set, \if, \endif
    .replace(/'(?:[^']|'')*'/g, "''");
  return text
    .split(";")
    .map((statement) => statement.trim())
    .filter(Boolean);
}

describe("db/operations/read-live-state.sql is read-only by construction", () => {
  const raw = read("db/operations/read-live-state.sql");
  const statements = statementsOf(raw);

  it("opens a READ ONLY transaction, runs only SELECT / WITH statements, and ends with ROLLBACK", () => {
    expect(statements[0]).toMatch(/^BEGIN READ ONLY$/i);
    expect(statements[statements.length - 1]).toMatch(/^ROLLBACK$/i);
    const middle = statements.slice(1, -1);
    expect(middle.length).toBeGreaterThanOrEqual(2);
    for (const statement of middle) {
      expect(statement, `not a SELECT/WITH statement: ${statement.slice(0, 80)}`).toMatch(/^(SELECT|WITH)\b/i);
    }
  });

  it("contains no write verb, no state-changing function, no session setting", () => {
    const body = statements.join(";\n");
    const verbs =
      /\b(insert|update|delete|create|alter|drop|truncate|grant|revoke|copy|merge|vacuum|analyze|cluster|reindex|refresh|lock|call|do|execute|prepare|listen|notify|comment|reassign|import|reset|discard|declare|fetch|savepoint|release|checkpoint|load|explain|set)\b/i;
    expect(body.match(verbs)?.[0]).toBeUndefined();
    const functions =
      /\b(set_config|nextval|setval|lastval|pg_advisory\w*|pg_terminate_backend|pg_cancel_backend|pg_reload_conf|pg_rotate_logfile|pg_switch_wal|pg_create_\w+|pg_drop_\w+|pg_sleep\w*|lo_\w+|dblink\w*|query_to_xml\w*|pg_read_\w+|pg_ls_\w+|pg_stat_file)\b/i;
    expect(body.match(functions)?.[0]).toBeUndefined();
  });

  it("reads only system catalogs and the migration ledger: no personal-data table is ever a FROM or JOIN source", () => {
    const body = statements.join(";\n");
    const sources = [...body.matchAll(/\b(?:from|join)\s+([a-z_][a-z0-9_]*)/gi)].map((match) => match[1].toLowerCase());
    const ctes = new Set(
      [...body.matchAll(/(?:\bwith|,)\s*([a-z_][a-z0-9_]*)\s*(?:\([^)]*\)\s*)?as\s*\(/gi)].map((match) => match[1].toLowerCase()),
    );
    const allowed = new Set([
      "pg_class", "pg_namespace", "pg_trigger", "pg_attribute", "pg_constraint", "pg_proc", "pg_policy",
      "yulalab_migration_ledger", "regexp_matches", ...ctes,
    ]);
    expect(ctes.size).toBeGreaterThan(5);
    const unexpected = sources.filter((name) => !allowed.has(name));
    expect(unexpected, `unexpected FROM/JOIN source: ${unexpected.join(", ")}`).toEqual([]);
    for (const personal of ["leads", "lead_consents", "event_outbox", "data_requests", "attributions", "request_gate_buckets", "request_gate_salts", "mail_quota_hours", "field_speed_counts", "data_request_proofs"]) {
      expect(sources, `${personal} must never be read`).not.toContain(personal);
    }
  });

  it("names exactly the files of db/operations/migration-order.json, in that order", () => {
    const listed = [...raw.matchAll(/\((\d+), '(\d{4}_[^']+\.sql)'\)/g)].map((match) => ({ sira: Number(match[1]), file: match[2] }));
    expect(listed.map((entry) => entry.file)).toEqual(FILES);
    expect(listed.map((entry) => entry.sira)).toEqual(FILES.map((_, index) => index + 1));
  });

  it("prints no connection detail: no host, URL, port, key or secret column is selected", () => {
    expect(raw).not.toMatch(/inet_server_addr|inet_client_addr|current_setting\('(?!server_version|transaction_read_only)/);
    expect(raw).not.toMatch(/\bapplied_by\b|\bprestate\b/);
  });
});

// ---------------------------------------------------------------------------------------------------------
// 2. The file against a real PostgreSQL
// ---------------------------------------------------------------------------------------------------------

type Row = { sira: number; migration: string; durum: string; dayanak: string };

/** Minimal RFC 4180 reader for `psql --csv` output (quoted fields, doubled quotes, newlines inside quotes). */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index];
    if (quoted) {
      if (ch === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (ch !== "\r") {
      field += ch;
    }
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function psql(url: string, schema: string, args: string[], input?: string) {
  return spawnSync("psql", [url, "--no-psqlrc", "-q", ...args], {
    encoding: "utf8",
    env: { ...process.env, PGOPTIONS: `-c search_path=${schema}` },
    input,
    timeout: 60_000,
  });
}

/** Runs the real script and returns its table. */
function report(url: string, schema: string): Row[] {
  const result = psql(url, schema, ["--csv", "--set=ON_ERROR_STOP=1", "--file", SCRIPT]);
  expect(result.status, `read-live-state.sql failed: ${result.stderr}`).toBe(0);
  const [header, ...rows] = parseCsv(result.stdout);
  expect(header).toEqual(["sira", "migration", "durum", "dayanak"]);
  return rows.map(([sira, migration, durum, dayanak]) => ({ sira: Number(sira), migration, durum, dayanak }));
}

const durumOf = (rows: Row[]) => Object.fromEntries(rows.filter((row) => row.sira >= 1 && row.sira <= FILES.length).map((row) => [row.migration, row.durum]));
const all = (durum: string) => Object.fromEntries(FILES.map((file) => [file, durum]));
const withDurum = (base: Record<string, string>, changes: Record<string, string>) => ({ ...base, ...changes });

function dbUrl(database: string): string {
  const url = new URL(DATABASE_URL);
  url.pathname = `/${database}`;
  return url.toString();
}

const SECOND_DATABASE = "t_rls_db";
const EMPTY = "t_rls_empty";
const RUNNER = "t_rls_runner";
const FULL = "t_rls_full";
const OWNER = "t_rls_owner";
const VIEW_OWNER = "t_rls_viewowner";
const INTAKE = "t_rls_intake";
const MAIL = "t_rls_mail";
const PURGE = "t_rls_purge";
const COUNT = "t_rls_count";
const TALLY = "t_rls_tally";
const ROLES = [OWNER, VIEW_OWNER, INTAKE, MAIL, PURGE, COUNT, TALLY];

let root: Pool; // the shared test database: creates and drops this suite's database, schemas and roles
let admin: Pool; // superuser in the suite's own database (full chain)
let pool: Pool; // superuser, search_path = FULL
let ownerLogin: Pool; // the table owner = migration role, a real non-superuser login
let closing = false; // set right before this suite drops its own database WITH (FORCE)
const tolerant = (p: Pool): Pool => tolerateServerTermination(p, () => closing);

const readSql = (file: string) => read(`db/migrations/${file}`);
const stripTx = (sql: string) => sql.replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, "");
const SETTINGS = () => `SELECT set_config('search_path', '${FULL}', true);
    SELECT set_config('yulalab.intake_role', '${INTAKE}', true);
    SELECT set_config('yulalab.mail_role', '${MAIL}', true);
    SELECT set_config('yulalab.purge_role', '${PURGE}', true);
    SELECT set_config('yulalab.count_role', '${COUNT}', true);
    SELECT set_config('yulalab.tally_role', '${TALLY}', true);
    SELECT set_config('yulalab.view_owner_role', '${VIEW_OWNER}', true);`;

const dropRoles = () => root.query(`DROP ROLE IF EXISTS ${ROLES.join(", ")}`);

/** The atomic runner (apply-0001-0004-atomic.sql) on the shared test database, retried only on a rolled-back deadlock (40P01). */
function runRunner(schema: string) {
  return retryOnDeadlockVictim(
    () =>
      psql(
        DATABASE_URL,
        schema,
        [
          "--set=VERBOSITY=verbose",
          `--set=target_schema=${schema}`,
          `--set=runtime_role=${INTAKE}`,
          `--set=intake_role=${INTAKE}`,
          `--set=mail_role=${MAIL}`,
          `--set=purge_role=${PURGE}`,
          "--file",
          APPLY_RUNNER,
        ],
      ),
    3,
  );
}

async function setup(): Promise<void> {
  root = tolerant(new Pool({ connectionString: testDatabaseUrl("public"), max: 1 }));
  await root.query(`DROP DATABASE IF EXISTS ${SECOND_DATABASE} WITH (FORCE)`);
  for (const schema of [EMPTY, RUNNER]) await root.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await dropRoles().catch(() => undefined);
  await dropRoles();
  await root.query(`CREATE ROLE ${OWNER} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT`);
  await root.query(`CREATE ROLE ${VIEW_OWNER} NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT`);
  for (const role of [INTAKE, MAIL, PURGE, COUNT, TALLY]) {
    await root.query(`CREATE ROLE ${role} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT`);
  }
  await root.query(`ALTER ROLE ${COUNT} CONNECTION LIMIT 2`);
  await root.query(`ALTER ROLE ${TALLY} CONNECTION LIMIT 8`);
  await root.query(`ALTER ROLE ${COUNT} SET statement_timeout = '10s'`);

  // State A: an empty schema. State B: the atomic runner only (0001-0004), run by the real runner script.
  await root.query(`CREATE SCHEMA ${EMPTY}`);
  await root.query(`CREATE SCHEMA ${RUNNER}`);
  const runner = runRunner(RUNNER);
  if (runner.status !== 0) throw new Error(`atomic runner failed (status ${runner.status}): ${runner.stderr}`);

  // State C: the whole chain 0001 -> 0027 in a database of its own (0010 refuses a count role that can create
  // temporary tables, which needs REVOKE TEMPORARY ON DATABASE ... FROM PUBLIC; that must not touch the shared
  // database). Set-up as tests/purge-request-gate.test.ts, plus 0005 and 0006 in their canonical place.
  await root.query(`CREATE DATABASE ${SECOND_DATABASE}`);
  await root.query(`REVOKE TEMPORARY ON DATABASE ${SECOND_DATABASE} FROM PUBLIC`);
  admin = tolerant(new Pool({ connectionString: dbUrl(SECOND_DATABASE), max: 2 }));
  await admin.query(`CREATE SCHEMA ${FULL} AUTHORIZATION ${OWNER}`);
  const url = (user?: string) => {
    const parsed = new URL(testDatabaseUrl(FULL));
    parsed.pathname = `/${SECOND_DATABASE}`;
    if (user) parsed.username = user;
    return parsed.toString();
  };
  pool = tolerant(new Pool({ connectionString: url(), max: 2 }));
  const base = ["0001_attribution.sql", "0002_leads_consents_outbox.sql", "0003_data_request_verification.sql"]
    .map((file) => readSql(file))
    .join("\n");
  await pool.query(`BEGIN;
    SET LOCAL ROLE ${OWNER};
    SET LOCAL search_path = ${FULL};
    ${base}
    SELECT set_config('yulalab.runtime_role', '${INTAKE}', true);
    SELECT set_config('yulalab.target_schema', '${FULL}', true);
    SELECT set_config('yulalab.intake_role', '${INTAKE}', true);
    SELECT set_config('yulalab.mail_role', '${MAIL}', true);
    SELECT set_config('yulalab.purge_role', '${PURGE}', true);
    ${readSql("0004_access_boundary.sql")}
    COMMIT;`);
  // The runner writes this ledger row in its own transaction; here 0004 was applied as plain SQL, so the same
  // row is added by hand (state B proves the real runner writes it).
  await pool.query(
    `INSERT INTO yulalab_migration_ledger (migration_id, prestate) VALUES ('0001-0004-access-boundary-v2', '{}'::jsonb)`,
  );
  ownerLogin = tolerant(new Pool({ connectionString: url(OWNER), max: 1 }));
  for (const file of ["0005_studio_acceptance_metric.sql", "0006_funnel_events_locales.sql", "0007_purge_expired_function.sql"]) {
    await ownerLogin.query(`BEGIN;\n${SETTINGS()}\n${stripTx(readSql(file))}\nCOMMIT;`);
  }
  // 0008: the founder gives ADMIN on the view owner only around the run.
  await admin.query(`GRANT ${VIEW_OWNER} TO ${OWNER} WITH ADMIN TRUE, INHERIT FALSE, SET FALSE`);
  try {
    await ownerLogin.query(`BEGIN;\n${SETTINGS()}\n${readSql("0008_purge_count_view.sql")}\nCOMMIT;`);
  } finally {
    await ownerLogin.query("ROLLBACK").catch(() => undefined);
    await admin.query(`REVOKE ${VIEW_OWNER} FROM ${OWNER}`);
  }
  await ownerLogin.query(`BEGIN;
    SELECT set_config('yulalab.target_schema', '${FULL}', true);
    ${SETTINGS()}
    ${readSql("0009_request_gate.sql")}
    COMMIT;`);
  await admin.query(`REVOKE ${VIEW_OWNER} FROM ${OWNER}`);
  await admin.query(`GRANT ${VIEW_OWNER} TO ${OWNER} WITH ADMIN TRUE, INHERIT FALSE, SET FALSE`);
  try {
    await ownerLogin.query(`BEGIN;\n${SETTINGS()}\n${readSql("0010_purge_request_gate.sql")}\nCOMMIT;`);
  } finally {
    await ownerLogin.query("ROLLBACK").catch(() => undefined);
    await admin.query(`REVOKE ${VIEW_OWNER} FROM ${OWNER}`);
  }
  // 0011 (WEB-061 d1): one additive ADD COLUMN; its own BEGIN/COMMIT is kept, the schema comes from the search_path.
  await ownerLogin.query(`SELECT set_config('search_path', '${FULL}', false)`);
  try {
    await ownerLogin.query(readSql("0011_data_request_product.sql"));
  } finally {
    await ownerLogin.query("ROLLBACK").catch(() => undefined);
    await ownerLogin.query("RESET search_path").catch(() => undefined);
  }
  // 0012 (WEB-064): like 0010, the migration role holds ADMIN on the view owner only around the run.
  await admin.query(`GRANT ${VIEW_OWNER} TO ${OWNER} WITH ADMIN TRUE, INHERIT FALSE, SET FALSE`);
  try {
    await ownerLogin.query(`BEGIN;\n${SETTINGS()}\n${readSql("0012_data_request_lifecycle.sql")}\nCOMMIT;`);
  } finally {
    await ownerLogin.query("ROLLBACK").catch(() => undefined);
    await admin.query(`REVOKE ${VIEW_OWNER} FROM ${OWNER}`);
  }
  // 0013 (WEB-206) restamps the view and the function (markers 0013): the reader must still call 0010 and 0012 applied.
  await admin.query(`GRANT ${VIEW_OWNER} TO ${OWNER} WITH ADMIN TRUE, INHERIT FALSE, SET FALSE`);
  try {
    await ownerLogin.query(`BEGIN;\n${SETTINGS()}\n${readSql("0013_open_request_ceiling.sql")}\nCOMMIT;`);
  } finally {
    await ownerLogin.query("ROLLBACK").catch(() => undefined);
    await admin.query(`REVOKE ${VIEW_OWNER} FROM ${OWNER}`);
  }
  // 0014 and 0015 (YL-061c): need only the mail role.
  await ownerLogin.query(`BEGIN;\n${SETTINGS()}\n${readSql("0014_mail_drain_lease.sql")}\nCOMMIT;`);
  await ownerLogin.query(`BEGIN;\n${SETTINGS()}\n${readSql("0015_mail_send_marker.sql")}\nCOMMIT;`);
  await ownerLogin.query(`BEGIN;\n${SETTINGS()}\n${readSql("0016_purge_role_columns.sql")}\nCOMMIT;`);
  // 0017 (YL-061e) restamps the view and the function like 0013: every earlier file must still read as applied.
  await admin.query(`GRANT ${VIEW_OWNER} TO ${OWNER} WITH ADMIN TRUE, INHERIT FALSE, SET FALSE`);
  try {
    await ownerLogin.query(`BEGIN;\n${SETTINGS()}\n${readSql("0017_manual_purge_send_marker.sql")}\nCOMMIT;`);
    // 0018 (YL-061f) restamps the function and adds to the stamp of the view.
    await ownerLogin.query(`BEGIN;\n${SETTINGS()}\n${readSql("0018_purge_ended_gate_rows.sql")}\nCOMMIT;`);
    // 0019 (YL-065 b): two additive columns.
    await ownerLogin.query(`BEGIN;\n${SETTINGS()}\n${stripTx(readSql("0019_display_locale.sql"))}\nCOMMIT;`);
    // 0020 (rights only), 0021 and 0022 (a count table each; the function is stamped again, the view's stamp gets longer), 0023 (two functions and their key), 0024 (one function), 0025 (the request proofs; stamped once more), 0026 (one view), 0027 (the login of the counts and the room of a day).
    for (const file of ["0020_narrow_database_rights.sql", "0021_mail_quota_hours.sql", "0022_field_speed_counts.sql", "0023_data_request_functions.sql", "0024_visit_totals.sql", "0025_data_request_proofs.sql", "0026_purge_due_ages.sql", "0027_tally_login.sql"]) {
      await ownerLogin.query(`BEGIN;\n${SETTINGS()}\n${readSql(file)}\nCOMMIT;`);
    }
  } finally {
    await ownerLogin.query("ROLLBACK").catch(() => undefined);
    await admin.query(`REVOKE ${VIEW_OWNER} FROM ${OWNER}`);
  }
}

async function teardown(): Promise<void> {
  await ownerLogin?.end();
  await pool?.end();
  await admin?.end();
  // pool.end() resolves before the sockets are really closed, so the FORCE drop below can still terminate them (57P01).
  closing = true;
  await root?.query(`DROP DATABASE IF EXISTS ${SECOND_DATABASE} WITH (FORCE)`);
  for (const schema of [EMPTY, RUNNER]) await root?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await dropRoles();
  await root?.end();
}

describe("read-live-state.sql against PostgreSQL", () => {
  beforeAll(setup, 180_000);
  afterAll(teardown, 60_000);

  it("state A, an empty schema: every file is uygulanmamış", () => {
    const rows = report(DATABASE_URL, EMPTY);
    expect(durumOf(rows)).toEqual(all("uygulanmamış"));
    const context = rows.find((row) => row.sira === 0);
    expect(context?.dayanak).toContain(`şema=${EMPTY}`);
    expect(context?.dayanak).toContain("salt-okur işlem=on");
    expect(rows.find((row) => row.sira === 30)?.dayanak).toBe("yulalab_migration_ledger tablosu yok");
    expect(rows.find((row) => row.sira === 29)?.dayanak).toBe("attributions_event_name_check yok");
    expect(rows.some((row) => row.sira === 31)).toBe(false);
  });

  it("state B, the atomic runner only: 0001-0004 uygulanmış (with the ledger row the runner wrote), the rest uygulanmamış", () => {
    const rows = report(DATABASE_URL, RUNNER);
    expect(durumOf(rows)).toEqual(
      withDurum(all("uygulanmamış"), {
        "0001_attribution.sql": "uygulanmış",
        "0002_leads_consents_outbox.sql": "uygulanmış",
        "0003_data_request_verification.sql": "uygulanmış",
        "0004_access_boundary.sql": "uygulanmış",
        "0004_studio_qualified_event.sql": "belirsiz",
      }),
    );
    expect(rows.find((row) => row.migration === "0004_access_boundary.sql")?.dayanak).toMatch(/^(\d+)\/\1 iz var$/);
    const ledger = rows.find((row) => row.sira === 30)?.dayanak ?? "";
    expect(ledger).toMatch(/^satırlar \(kimlik@UTC zamanı\): 0001-0004-access-boundary-v2@\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    const allowlist = rows.find((row) => row.sira === 29)?.dayanak ?? "";
    expect(allowlist).toContain("13 ad:");
    expect(allowlist).toContain("; kısıt yorumu=yok");
    expect(rows.some((row) => row.sira === 31)).toBe(false);
  });

  it("state C, the full 0001 -> 0027 chain: every file uygulanmış except 0004_studio, which leaves no trace of its own", () => {
    const rows = report(dbUrl(SECOND_DATABASE), FULL);
    expect(durumOf(rows)).toEqual(withDurum(all("uygulanmış"), { "0004_studio_qualified_event.sql": "belirsiz" }));
    for (const row of rows.filter((entry) => entry.sira >= 1 && entry.sira <= FILES.length && entry.sira !== 5)) {
      expect(row.dayanak, row.migration).toMatch(/^(\d+)\/\1 iz var$/);
    }
    const allowlist = rows.find((row) => row.sira === 29)?.dayanak ?? "";
    expect(allowlist).toContain("16 ad:");
    expect(allowlist).toContain("lead_form_submitted");
    expect(allowlist).toContain("yulalab:migration=0006:funnel-events-locales");
    expect(rows.some((row) => row.sira === 31)).toBe(false);
    expect(rows.find((row) => row.sira === 0)?.dayanak).toContain(`veritabanı adı=${SECOND_DATABASE}`);
  });

  it("a mixed state is belirsiz: 0006 applied straight on the runner state shows 0006 uygulanmış and 0005 belirsiz", () => {
    const apply = psql(DATABASE_URL, RUNNER, ["--set=ON_ERROR_STOP=1", "--file", path.join(ROOT, "db/migrations/0006_funnel_events_locales.sql")]);
    expect(apply.status, `0006 on the runner state failed: ${apply.stderr}`).toBe(0);
    const rows = report(DATABASE_URL, RUNNER);
    expect(durumOf(rows)).toEqual(
      withDurum(all("uygulanmamış"), {
        "0001_attribution.sql": "uygulanmış",
        "0002_leads_consents_outbox.sql": "uygulanmış",
        "0003_data_request_verification.sql": "uygulanmış",
        "0004_access_boundary.sql": "uygulanmış",
        "0004_studio_qualified_event.sql": "belirsiz",
        "0005_studio_acceptance_metric.sql": "belirsiz",
        "0006_funnel_events_locales.sql": "uygulanmış",
      }),
    );
    expect(rows.find((row) => row.migration === "0005_studio_acceptance_metric.sql")?.dayanak).toMatch(/^1\/6 iz var; eksik: /);
  });

  it("runs without changing the catalog, and is refused by the database the moment it tries to write", async () => {
    const snapshot = async () =>
      (
        await pool.query(
          `SELECT md5(string_agg(c.relname || ':' || c.relkind::text || ':' || c.relrowsecurity::text || ':' || coalesce(c.relacl::text, '') || ':' || coalesce(obj_description(c.oid, 'pg_class'), ''), ',' ORDER BY c.relname)) AS hash,
                  count(*)::int AS objects
             FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1`,
          [FULL],
        )
      ).rows[0];
    const before = await snapshot();
    report(dbUrl(SECOND_DATABASE), FULL);
    expect(await snapshot()).toEqual(before);

    // Negative control: the same script with one write added before ROLLBACK must fail because of the READ ONLY
    // transaction (SQLSTATE 25006), and must leave nothing behind.
    const tampered = read("db/operations/read-live-state.sql").replace(/^ROLLBACK;$/m, "CREATE TABLE t_rls_probe (x integer);\nROLLBACK;");
    expect(tampered).toContain("t_rls_probe");
    const attempt = psql(dbUrl(SECOND_DATABASE), FULL, ["--csv", "--set=ON_ERROR_STOP=1", "--file=-"], tampered);
    expect(attempt.status).not.toBe(0);
    expect(attempt.stderr).toMatch(/read-only transaction/i);
    const probe = await pool.query(`SELECT to_regclass('${FULL}.t_rls_probe') AS found`);
    expect(probe.rows[0].found).toBeNull();
  });
});
