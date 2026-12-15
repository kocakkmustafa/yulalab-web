import { readFileSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { tolerateServerTermination } from "./helpers/pool-termination";
import { requireTestDatabaseUrl, testDatabaseUrl } from "./helpers/attribution-db";

/**
 * WEB-188: db/operations/read-mail-grants.sql reports, per role, the table, column and row-level-security
 * rights on event_outbox, leads and data_requests. This suite proves (1) the file can only read catalogs
 * (statement shape, no write verb, no table of personal data as a source) and (2) on a database carrying
 * the whole chain 0001 -> 0011 it reports intake SELECT, INSERT; mail SELECT, DELETE plus UPDATE on three
 * columns only, and no stale column right.
 */
const ROOT = path.resolve(import.meta.dirname, "..");
const SCRIPT = path.join(ROOT, "db/operations/read-mail-grants.sql");
const read = (relative: string) => readFileSync(path.join(ROOT, relative), "utf8");
const DATABASE_URL = requireTestDatabaseUrl();

function statementsOf(sql: string): string[] {
  const text = sql
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/--[^\n]*/g, "")
    .replace(/^\\.*$/gm, "")
    .replace(/'(?:[^']|'')*'/g, "''");
  return text
    .split(";")
    .map((statement) => statement.trim())
    .filter(Boolean);
}

describe("db/operations/read-mail-grants.sql is read-only by construction", () => {
  const raw = read("db/operations/read-mail-grants.sql");
  const statements = statementsOf(raw);

  it("opens a READ ONLY transaction, runs only SELECT / WITH statements, and ends with ROLLBACK", () => {
    expect(statements[0]).toMatch(/^BEGIN READ ONLY$/i);
    expect(statements[statements.length - 1]).toMatch(/^ROLLBACK$/i);
    const middle = statements.slice(1, -1);
    expect(middle.length).toBe(1);
    expect(middle[0]).toMatch(/^(SELECT|WITH)\b/i);
  });

  it("contains no write verb and no state-changing function", () => {
    const body = statements.join(";\n");
    const verbs =
      /\b(insert|update|delete|create|alter|drop|truncate|grant|revoke|copy|merge|vacuum|analyze|cluster|reindex|refresh|lock|call|do|execute|prepare|listen|notify|comment|reassign|import|reset|discard|declare|fetch|savepoint|release|checkpoint|load|explain|set)\b/i;
    // The privilege names inside string literals were blanked above; none may remain as a verb.
    expect(body.match(verbs)?.[0]).toBeUndefined();
    const functions = /\b(set_config|nextval|setval|pg_advisory\w*|pg_terminate_backend|pg_sleep\w*|lo_\w+|dblink\w*|pg_read_\w+|pg_ls_\w+)\b/i;
    expect(body.match(functions)?.[0]).toBeUndefined();
  });

  it("reads only system catalogs: no table of the application is ever a FROM or JOIN source", () => {
    const body = statements.join(";\n");
    const sources = [...body.matchAll(/\b(?:from|join)\s+([a-z_][a-z0-9_]*)/gi)].map((match) => match[1].toLowerCase());
    const ctes = new Set(
      [...body.matchAll(/(?:\bwith|,)\s*([a-z_][a-z0-9_]*)\s*(?:\([^)]*\)\s*)?as\s*\(/gi)].map((match) => match[1].toLowerCase()),
    );
    const allowed = new Set([
      "pg_class", "pg_namespace", "pg_attribute", "pg_policy", "pg_roles", "aclexplode", "unnest", "lateral",
      ...ctes,
    ]);
    expect(ctes.size).toBeGreaterThan(5);
    const unexpected = sources.filter((name) => !allowed.has(name));
    expect(unexpected, `unexpected FROM/JOIN source: ${unexpected.join(", ")}`).toEqual([]);
    for (const personal of ["leads", "lead_consents", "event_outbox", "data_requests", "attributions"]) {
      expect(sources, `${personal} must never be read`).not.toContain(personal);
    }
  });

  it("states who runs it and how, and prints no connection detail", () => {
    expect(raw).toMatch(/Who runs it/);
    expect(raw).toMatch(/PGOPTIONS='-c search_path=<schema>'/);
    expect(raw).toMatch(/Output: one table/);
    expect(raw).not.toMatch(/inet_server_addr|inet_client_addr|current_setting/);
  });
});

type Row = { bolum: string; nesne: string; rol_tipi: string; rol: string; ayrinti: string };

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

function dbUrl(database: string): string {
  const url = new URL(DATABASE_URL);
  url.pathname = `/${database}`;
  return url.toString();
}

const SECOND_DATABASE = "t_mg_db";
const FULL = "t_mg_full";
const OWNER = "t_mg_owner";
const VIEW_OWNER = "t_mg_viewowner";
const INTAKE = "t_mg_intake";
const MAIL = "t_mg_mail";
const PURGE = "t_mg_purge";
const COUNT = "t_mg_count";
const MEMBER = "t_mg_member";
const ROLES = [OWNER, VIEW_OWNER, INTAKE, MAIL, PURGE, COUNT, MEMBER];

let root: Pool;
let admin: Pool;
let pool: Pool;
let ownerLogin: Pool;
let closing = false;
const tolerant = (p: Pool): Pool => tolerateServerTermination(p, () => closing);

const readSql = (file: string) => read(`db/migrations/${file}`);
const stripTx = (sql: string) => sql.replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, "");
const SETTINGS = () => `SELECT set_config('search_path', '${FULL}', true);
    SELECT set_config('yulalab.intake_role', '${INTAKE}', true);
    SELECT set_config('yulalab.mail_role', '${MAIL}', true);
    SELECT set_config('yulalab.purge_role', '${PURGE}', true);
    SELECT set_config('yulalab.count_role', '${COUNT}', true);
    SELECT set_config('yulalab.view_owner_role', '${VIEW_OWNER}', true);`;

const dropRoles = () => root.query(`DROP ROLE IF EXISTS ${ROLES.join(", ")}`);

async function setup(): Promise<void> {
  root = tolerant(new Pool({ connectionString: testDatabaseUrl("public"), max: 1 }));
  await root.query(`DROP DATABASE IF EXISTS ${SECOND_DATABASE} WITH (FORCE)`);
  await dropRoles().catch(() => undefined);
  await dropRoles();
  await root.query(`CREATE ROLE ${OWNER} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT`);
  await root.query(`CREATE ROLE ${VIEW_OWNER} NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT`);
  for (const role of [INTAKE, MAIL, PURGE, COUNT]) {
    await root.query(`CREATE ROLE ${role} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT`);
  }
  await root.query(`ALTER ROLE ${COUNT} CONNECTION LIMIT 2`);
  await root.query(`ALTER ROLE ${COUNT} SET statement_timeout = '10s'`);

  // The whole chain 0001 -> 0011 in a database of its own (same set-up as tests/read-live-state.test.ts).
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
  ownerLogin = tolerant(new Pool({ connectionString: url(OWNER), max: 1 }));
  for (const file of ["0005_studio_acceptance_metric.sql", "0006_funnel_events_locales.sql", "0007_purge_expired_function.sql"]) {
    await ownerLogin.query(`BEGIN;\n${SETTINGS()}\n${stripTx(readSql(file))}\nCOMMIT;`);
  }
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
}

async function teardown(): Promise<void> {
  await ownerLogin?.end();
  await pool?.end();
  await admin?.end();
  closing = true;
  await root?.query(`DROP DATABASE IF EXISTS ${SECOND_DATABASE} WITH (FORCE)`);
  await dropRoles();
  await root?.end();
}

function report(): { rows: Row[]; stdout: string } {
  const result = spawnSync("psql", [dbUrl(SECOND_DATABASE), "--no-psqlrc", "-q", "--csv", "--set=ON_ERROR_STOP=1", "--file", SCRIPT], {
    encoding: "utf8",
    env: { ...process.env, PGOPTIONS: `-c search_path=${FULL}` },
    timeout: 60_000,
  });
  expect(result.status, `read-mail-grants.sql failed: ${result.stderr}`).toBe(0);
  const [header, ...rows] = parseCsv(result.stdout);
  expect(header).toEqual(["bolum", "nesne", "rol_tipi", "rol", "ayrinti"]);
  return { rows: rows.map(([bolum, nesne, rol_tipi, rol, ayrinti]) => ({ bolum, nesne, rol_tipi, rol, ayrinti })), stdout: result.stdout };
}

const find = (rows: Row[], bolum: string, nesne: string, rol: string) =>
  rows.filter((row) => row.bolum === bolum && row.nesne === nesne && row.rol === rol).map((row) => row.ayrinti);

describe("read-mail-grants.sql against PostgreSQL (chain 0001 -> 0011)", () => {
  beforeAll(setup, 180_000);
  afterAll(teardown, 60_000);

  it("event_outbox: intake holds SELECT, INSERT and no column grant", () => {
    const { rows } = report();
    expect(find(rows, "tablo", "event_outbox", INTAKE)).toEqual(["INSERT, SELECT"]);
    expect(find(rows, "sutun", "event_outbox", INTAKE)).toEqual([]);
    expect(rows.find((row) => row.rol === INTAKE)?.rol_tipi).toBe("intake");
  });

  it("event_outbox: mail holds SELECT, DELETE and UPDATE on exactly attempts, delivered_at, purge_at", () => {
    const { rows } = report();
    expect(find(rows, "tablo", "event_outbox", MAIL)).toEqual(["DELETE, SELECT"]);
    expect(find(rows, "sutun", "event_outbox", MAIL)).toEqual(["UPDATE (attempts, delivered_at, purge_at)"]);
    expect(rows.find((row) => row.rol === MAIL)?.rol_tipi).toBe("mail");
  });

  it("no stale column right survives: no other role or column holds a column grant on event_outbox", () => {
    const { rows } = report();
    const columns = rows.filter((row) => row.bolum === "sutun" && row.nesne === "event_outbox");
    expect(columns.map((row) => `${row.rol}:${row.ayrinti}`)).toEqual([`${MAIL}:UPDATE (attempts, delivered_at, purge_at)`]);
    for (const stale of ["payload_json", "event_type", "aggregate_id", "created_at"]) {
      expect(columns.some((row) => row.ayrinti.includes(stale)), `stale column grant ${stale}`).toBe(false);
    }
    expect(rows.some((row) => row.rol === "PUBLIC" && row.ayrinti !== "(yok)" && row.bolum === "tablo")).toBe(false);
  });

  it("leads and data_requests: mail rights are the 0004 ones; row-level security is on and forced", () => {
    const { rows } = report();
    expect(find(rows, "tablo", "leads", MAIL)).toEqual(["SELECT"]);
    expect(find(rows, "tablo", "data_requests", MAIL)).toEqual(["SELECT"]);
    expect(find(rows, "sutun", "data_requests", MAIL)).toEqual([
      "UPDATE (purge_at, verification_expires_at, verification_sent_at, verification_state, verification_token_hash)",
    ]);
    for (const table of ["event_outbox", "leads", "data_requests"]) {
      expect(find(rows, "rls", table, "")).toEqual(["etkin=true, zorlanmis=true"]);
    }
  });

  it("lists the policies by name, command and role", () => {
    const { rows } = report();
    expect(find(rows, "politika", "event_outbox", INTAKE)).toEqual(["yulalab_intake_access ALL"]);
    expect(find(rows, "politika", "event_outbox", MAIL).sort()).toEqual([
      "yulalab_mail_delete DELETE",
      "yulalab_mail_select SELECT",
      "yulalab_mail_update UPDATE",
    ]);
  });

  it("prints no value: rows carrying marker values sit in the tables and none of them reaches the output", async () => {
    const MARKER_EMAIL = "marker-person-7731@example.com";
    const MARKER_PAYLOAD = "MARKER_PAYLOAD_7731";
    try {
      await admin.query(
        `INSERT INTO ${FULL}.event_outbox (event_type, aggregate_id, payload_json, purge_at)
         VALUES ('lead_receipt', gen_random_uuid(), jsonb_build_object('marker', '${MARKER_PAYLOAD}'), now() + interval '1 day')`,
      );
      await admin.query(
        `INSERT INTO ${FULL}.data_requests (email, request_type, verification_state) VALUES ('${MARKER_EMAIL}', 'access', 'verified')`,
      );
      // The tables are not empty: there is something to leak.
      const outbox = await admin.query(`SELECT count(*)::int AS n FROM ${FULL}.event_outbox`);
      const requests = await admin.query(`SELECT count(*)::int AS n FROM ${FULL}.data_requests`);
      expect(outbox.rows[0].n).toBeGreaterThan(0);
      expect(requests.rows[0].n).toBeGreaterThan(0);
      const { rows, stdout } = report();
      expect(new Set(rows.map((row) => row.bolum))).toEqual(new Set(["tablo", "sutun", "rls", "politika"]));
      expect(stdout).not.toContain(MARKER_EMAIL);
      expect(stdout).not.toContain(MARKER_PAYLOAD);
      expect(stdout).not.toMatch(/@|payload|password|postgres:\/\//i);
    } finally {
      await admin.query(`DELETE FROM ${FULL}.event_outbox`);
      await admin.query(`DELETE FROM ${FULL}.data_requests`);
    }
  });

  it("rights held only through role membership are NOT listed (documented limit: the report reads direct ACL entries)", async () => {
    await root.query(`CREATE ROLE ${MEMBER} NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE`);
    try {
      await root.query(`GRANT ${MAIL} TO ${MEMBER}`);
      // The member really can use the mail role's rights (a plain GRANT inherits by default)...
      const effective = await admin.query(
        `SELECT has_table_privilege('${MEMBER}', '${FULL}.event_outbox', 'DELETE') AS can_delete`,
      );
      expect(effective.rows[0].can_delete).toBe(true);
      // ... and the report does not show it. If the report ever resolves membership, this
      // assertion must change together with the header of read-mail-grants.sql.
      const { rows } = report();
      expect(rows.some((row) => row.rol === MEMBER)).toBe(false);
      expect(find(rows, "tablo", "event_outbox", MAIL)).toEqual(["DELETE, SELECT"]);
    } finally {
      await root.query(`DROP ROLE IF EXISTS ${MEMBER}`);
    }
  });
});
