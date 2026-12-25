import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { Pool, type PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { recordAttribution } from "@/server/attribution";
import { completeDataRequest, completionProof, createDataRequest, type DataRequestInput, verifyDataRequest } from "@/server/data-requests";
import { DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV, DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV } from "@/server/data-request-token";
import { createLead } from "@/server/leads";
import { drainWithLease } from "@/server/mail";
import { raiseAlert } from "@/server/mail-admission";
import { APPROVED_MAIL_IDENTITY, MAIL_IDENTITY_ENV } from "@/server/mail-identity";
import { claimOnce } from "@/server/once-claim";
import { consumeRequestGate, resetRequestGateCache } from "@/server/request-gate";
import { testDatabaseUrl } from "./helpers/attribution-db";
import { FUNCTIONS, OTHER_RIGHTS, RELATIONS, ROLE_NAMES, type RoleName, ROW_RULES, STILL_OPEN } from "./helpers/db-role-matrix";
import { FAKE_TEMPLATE_IDS, installFakeTemplateIds } from "./helpers/fake-template-ids";
import { tolerateServerTermination } from "./helpers/pool-termination";
import { syntheticMailProvider } from "./helpers/synthetic-mail-provider";

/**
 * YL-071a: role by table, refused for real. The repository's own runner applies every migration as the table owner to a
 * database of its own. The matrix is read from that database and compared with helpers/db-role-matrix.ts; then each role
 * tries everything it may not do and nothing may have changed afterwards.
 */
const DB = "t_rm_db";
const SCHEMA = "t_rm";
const ROLE = Object.fromEntries(ROLE_NAMES.map((name) => [name, `t_rm_${name}`])) as Record<RoleName, string>;
const LOGINS = ROLE_NAMES.filter((name) => name !== "viewowner");
/** Without the views: the table owner has a right on every table and on no view. */
const TABLES = Object.keys(RELATIONS).filter((name) => RELATIONS[name].owner !== "");

let root: Pool;
let admin: Pool;
const pools = {} as Record<RoleName, Pool>;
let closing = false;

installFakeTemplateIds();
const url = (user?: string) => {
  const parsed = new URL(testDatabaseUrl(SCHEMA));
  parsed.pathname = `/${DB}`;
  if (user) Object.assign(parsed, { username: user, password: "" });
  if (user === ROLE.owner) parsed.searchParams.delete("options");
  return parsed.toString();
};
const open = (connectionString: string, max = 2) =>
  tolerateServerTermination(new Pool({ connectionString, max }), () => closing);
const dropRoles = () => root.query(`DROP ROLE IF EXISTS ${Object.values(ROLE).join(", ")}, t_rm_new`);

/** One connection that IS the role: a real login, or for the NOLOGIN view owner the session authorization of one. */
async function as<T>(role: RoleName, work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await (pools[role] ?? admin).connect();
  try {
    if (!pools[role]) await client.query(`SET SESSION AUTHORIZATION ${ROLE[role]}`);
    await client.query(`SET search_path = ${SCHEMA}`);
    expect((await client.query("SELECT session_user AS s, current_user AS c")).rows).toEqual([{ s: ROLE[role], c: ROLE[role] }]);
    return await work(client);
  } finally {
    client.release(true);
  }
}
/** Runs each statement on its own; returns those that were NOT refused. `grantOnly`: a refusal by a row rule (also 42501) does not count. */
async function notRefused(role: RoleName, statements: string[], codes = ["42501"], grantOnly = false): Promise<string[]> {
  return as(role, async (client) => {
    const wrong: string[] = [];
    for (const sql of statements) {
      const code = await client.query(sql).then(() => "accepted", (error: { code?: string; message: string }) =>
        error.code === "42501" && grantOnly && !error.message.startsWith("permission denied") ? error.message : error.code ?? String(error));
      if (!codes.includes(code)) wrong.push(`${role}: ${sql} -> ${code}`);
    }
    return wrong;
  });
}

const seedSql = `
  INSERT INTO attributions (event_version, session_id_hash, event_name, locale, page_path, purge_at)
    VALUES (1, repeat('a', 64), 'home_primary_cta', 'tr', '/tr', now() + interval '30 days');
  INSERT INTO leads (name, email, intent, message, locale, dedupe_key) VALUES ('Ada', 'ada@example.test', 'studio', 'hello', 'tr', repeat('a', 64));
  INSERT INTO lead_consents (lead_id, notice_version, lawful_basis) SELECT id, '2026-01-01', 'consent' FROM leads;
  INSERT INTO data_requests (email, request_type, product, verification_state, verification_token_hash, verification_token_key_id, verification_queue_expires_at, purge_at)
    VALUES ('eve@example.test', 'delete', 'lifeos', 'pending', repeat('b', 64), 'k1', now() + interval '30 days', now() + interval '30 days'),
           ('bob@example.test', 'access', 'motion', 'verified', NULL, 'k1', now() + interval '30 days', now() + interval '30 days');
  INSERT INTO data_requests (email, request_type, product, verification_state, verification_token_hash, verification_token_key_id, verification_queue_expires_at, purge_at, verification_sent_at, verification_expires_at)
    VALUES ('sent@example.test', 'access', 'lifeos', 'pending', repeat('e', 64), 'k1', now() + interval '30 days', now() + interval '30 days', now(), now() + interval '24 hours');
  INSERT INTO event_outbox (event_type, aggregate_id, payload_json) SELECT 'lead_internal_route', id, '{}'::jsonb FROM leads
    UNION ALL SELECT 'data_request_verification', id, '{}'::jsonb FROM data_requests WHERE verification_state = 'pending'
    UNION ALL SELECT 'data_request_staff_notice', id, '{}'::jsonb FROM data_requests WHERE verification_state = 'verified';
  INSERT INTO request_gate_buckets (key, scope, window_start, hits, expires_at) VALUES (repeat('c', 64), 'seed', now(), 2, now() + interval '1 hour');
  INSERT INTO request_gate_salts (day, salt) VALUES (current_date - 1, decode(repeat('ab', 32), 'hex'));
  INSERT INTO mail_quota_hours (hour, verification, staff) VALUES (date_trunc('hour', now(), 'UTC'), 3, 1);
  INSERT INTO field_speed_counts (week, device, page, metric, value, hits)
    VALUES (date_trunc('week', now() AT TIME ZONE 'UTC')::date, 'phone', 'home', 'lcp', 1300, 2);
  INSERT INTO data_request_completion_key (proof_sha256, expires_at) VALUES (repeat('9', 64), now() + interval '1 day');
  INSERT INTO data_request_proofs (request_number, closed_on, result) VALUES (gen_random_uuid(), (now() AT TIME ZONE 'UTC')::date, 'fulfilled');
  INSERT INTO yulalab_migration_ledger (migration_id, prestate) VALUES ('seed', '{}') ON CONFLICT DO NOTHING`;

/** How a function with arguments is called; the others are called as they are named. */
const CALLS: Record<string, string> = {
  purge_expired: "purge_expired(false, now() + interval '1 day')",
  verify_data_request: "verify_data_request(repeat('a', 64))",
  complete_data_request: "complete_data_request(gen_random_uuid(), 'staff-1', NULL, repeat('a', 64))",
  visit_totals: "visit_totals(30)",
};

/** Every row of every table, and every right, policy, membership, role setting and object: "nothing changed". */
async function state(): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const table of TABLES) {
    const { rows } = await admin.query(`SELECT count(*)::int AS n, md5(string_agg(t::text, '|' ORDER BY t::text)) AS sum FROM ${table} t`);
    expect(rows[0].n, `${table} needs a seeded row, or "unchanged" proves nothing`).toBeGreaterThan(0);
    result[table] = `${rows[0].n} ${rows[0].sum}`;
  }
  const { rows } = await admin.query(`SELECT md5(concat(
    (SELECT string_agg(concat_ws(' ', oid, relname, relowner, relacl, relrowsecurity, relforcerowsecurity), '|' ORDER BY oid) FROM pg_class WHERE relnamespace::regnamespace::text !~ '^pg_t'),
    (SELECT string_agg(concat_ws(' ', attrelid, attname, attacl), '|' ORDER BY attrelid, attnum) FROM pg_attribute WHERE attrelid >= 16384),
    (SELECT string_agg(concat_ws(' ', oid, proname, proowner, proacl), '|' ORDER BY oid) FROM pg_proc),
    (SELECT string_agg(concat_ws(' ', oid, nspname, nspacl), '|' ORDER BY oid) FROM pg_namespace WHERE nspname !~ '^pg_t'),
    (SELECT string_agg(p::text, '|' ORDER BY p.oid) FROM pg_policy p), (SELECT string_agg(t::text, '|' ORDER BY t.oid) FROM pg_trigger t),
    (SELECT string_agg(r::text, '|' ORDER BY r.rolname) FROM pg_roles r WHERE rolname LIKE 't\\_rm\\_%'),
    (SELECT count(*) FROM pg_largeobject_metadata), '|',
    (SELECT count(*) FROM pg_auth_members m WHERE m.member::regrole::text LIKE 't\\_rm\\_%' OR m.roleid::regrole::text LIKE 't\\_rm\\_%'))) AS sum`);
  return { ...result, catalog: rows[0].sum };
}

beforeAll(async () => {
  // This file drops a database and roles by name before the runner's own check: a local server only.
  expect(["localhost", "127.0.0.1", "[::1]"]).toContain(new URL(testDatabaseUrl(SCHEMA)).hostname);
  root = open(testDatabaseUrl("public"), 1);
  await root.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
  await dropRoles();
  await root.query(`CREATE DATABASE ${DB}`);
  await root.query(`REVOKE TEMPORARY ON DATABASE ${DB} FROM PUBLIC`); // set-up step of the runbook, required by 0008
  for (const role of ROLE_NAMES) {
    await root.query(`CREATE ROLE ${ROLE[role]} ${role === "viewowner" ? "NOLOGIN" : "LOGIN"} NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT`);
  }
  await root.query(`ALTER ROLE ${ROLE.count} CONNECTION LIMIT 2`);
  await root.query(`ALTER ROLE ${ROLE.tally} CONNECTION LIMIT 8`);
  await root.query(`ALTER ROLE ${ROLE.count} SET statement_timeout = '10s'`);
  admin = open(url(), 4);
  await admin.query(`CREATE SCHEMA ${SCHEMA} AUTHORIZATION ${ROLE.owner}`);
  await admin.query(`GRANT ${ROLE.viewowner} TO ${ROLE.owner} WITH ADMIN TRUE, INHERIT FALSE, SET FALSE`);
  const env: NodeJS.ProcessEnv = {
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(PG|NODE_)/.test(name))),
    NODE_ENV: "test", YULA_MIGRATE_TARGET: "test", MIGRATION_DATABASE_URL: url(ROLE.owner), YULA_MIGRATE_SCHEMA: SCHEMA,
    YULA_MIGRATE_INTAKE_ROLE: ROLE.intake, YULA_MIGRATE_MAIL_ROLE: ROLE.mail, YULA_MIGRATE_PURGE_ROLE: ROLE.purge,
    YULA_MIGRATE_COUNT_ROLE: ROLE.count, YULA_MIGRATE_TALLY_ROLE: ROLE.tally, YULA_MIGRATE_VIEW_OWNER_ROLE: ROLE.viewowner,
  };
  await promisify(execFile)(process.execPath,
    [path.resolve(import.meta.dirname, "../scripts/db/migrate.mjs"), "apply", "--throwaway-db", DB], { env });
  await admin.query(`REVOKE ${ROLE.viewowner} FROM ${ROLE.owner}`); // the founder's step after the run
  for (const role of LOGINS) pools[role] = open(url(ROLE[role]));
  await admin.query(seedSql);
}, 180_000);

afterAll(async () => {
  vi.unstubAllEnvs();
  closing = true;
  for (const pool of [...Object.values(pools), admin]) await pool?.end();
  await root.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
  await dropRoles();
  await root.end();
});

describe("the matrix, read from the database", () => {
  const short = (name: string) => ROLE_NAMES.find((role) => ROLE[role] === name) ?? name;
  /** Every right that somebody else than the object's owner holds, on anything, including PostgreSQL's built-in defaults. */
  const GRANTS = `SELECT * FROM (
      SELECT 'relation ' || c.relname AS object, c.relnamespace AS ns, acl.*, c.relowner AS holder FROM pg_class c, aclexplode(c.relacl) acl
      UNION ALL SELECT 'column ' || c.relname || '.' || a.attname, c.relnamespace, acl.*, c.relowner
        FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid, aclexplode(a.attacl) acl
      UNION ALL SELECT 'function ' || p.proname, p.pronamespace, acl.*, p.proowner FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
      UNION ALL SELECT 'schema ' || nspname, oid, acl.*, nspowner FROM pg_namespace, aclexplode(coalesce(nspacl, acldefault('n', nspowner))) acl
      UNION ALL SELECT 'database', 0, acl.*, datdba FROM pg_database, aclexplode(coalesce(datacl, acldefault('d', datdba))) acl WHERE datname = current_database()
      UNION ALL SELECT 'parameter ' || parname, 0, acl.*, 10 FROM pg_parameter_acl, aclexplode(paracl) acl
      UNION ALL SELECT 'default rights', defaclnamespace, acl.*, defaclrole FROM pg_default_acl, aclexplode(defaclacl) acl
    ) g WHERE grantee <> holder AND (grantee >= 16384 OR ns = 0 OR ns >= 16384 OR ns = 'public'::regnamespace)`;

  it("every relation, column and role has an answer, and the answer is what the database gives", async () => {
    const { rows: found } = await admin.query<{ name: string }>(
      `SELECT DISTINCT r.rolname AS name FROM pg_roles r WHERE NOT r.rolsuper AND r.oid IN (
         SELECT grantee FROM (${GRANTS}) grants UNION SELECT unnest(polroles) FROM pg_policy
         UNION SELECT relowner FROM pg_class UNION SELECT proowner FROM pg_proc)`);
    expect(found.map((r) => short(r.name)).sort()).toEqual([...ROLE_NAMES].sort());

    const { rows } = await admin.query<{ relation: string; columns: string; security: string; role: string; rights: string }>(
      `SELECT CASE WHEN n.nspname = $1 THEN '' ELSE n.nspname || '.' END || c.relname AS relation, r.rolname AS role,
              (SELECT string_agg(attname, ' ' ORDER BY attname COLLATE "C") FROM pg_attribute WHERE attrelid = c.oid AND attnum > 0 AND NOT attisdropped) AS columns,
              CASE WHEN c.relrowsecurity AND c.relforcerowsecurity THEN 'forced' WHEN c.relrowsecurity THEN 'not forced' ELSE 'none' END AS security,
              (SELECT CASE WHEN count(*) FILTER (WHERE whole) = 8 THEN 'ALL' ELSE coalesce(string_agg(CASE WHEN whole THEN verb ELSE verb || '(' || part || ')' END, ' ' ORDER BY pos)
                             FILTER (WHERE whole OR part IS NOT NULL), '') END
                 FROM (SELECT verb, pos, has_table_privilege(r.oid, c.oid, verb) AS whole,
                              CASE WHEN verb IN ('SELECT', 'INSERT', 'UPDATE', 'REFERENCES') THEN
                                (SELECT string_agg(attname, ' ' ORDER BY attname COLLATE "C") FROM pg_attribute
                                  WHERE attrelid = c.oid AND attnum > 0 AND NOT attisdropped AND has_column_privilege(r.oid, c.oid, attnum, verb)) END AS part
                         FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN']) WITH ORDINALITY v(verb, pos)) x) AS rights
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace CROSS JOIN pg_roles r
        WHERE n.nspname !~ '^(pg_|information_schema$)' AND c.relkind NOT IN ('i', 'I', 'c', 't') AND r.rolname = ANY($2)`,
      [SCHEMA, Object.values(ROLE)]);
    const actual: Record<string, Record<string, string>> = {};
    for (const row of rows) {
      actual[row.relation] ??= { columns: row.columns, rowSecurity: row.security };
      actual[row.relation][short(row.role)] = row.rights;
    }
    expect(actual).toEqual(RELATIONS);
  });

  it("functions, schemas, the database and default rights: nobody holds more, PUBLIC nothing of ours, nobody may pass a right on", async () => {
    const { rows: functions } = await admin.query<{ name: string; roles: string[] }>(
      `SELECT p.oid::regprocedure::text AS name, coalesce(array_agg(r.rolname::text) FILTER (WHERE has_function_privilege(r.oid, p.oid, 'EXECUTE')), '{}') AS roles
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace CROSS JOIN pg_roles r
        WHERE n.nspname !~ '^(pg_|information_schema$)' AND r.rolname = ANY($1) GROUP BY p.oid`, [Object.values(ROLE)]);
    expect(Object.fromEntries(functions.map((f) => [f.name, f.roles.map(short).sort()]))).toEqual(FUNCTIONS);

    const { rows } = await admin.query<{ object: string; ours: boolean; grantee: string; privilege_type: string; is_grantable: boolean }>(
      `SELECT object, ns = $1::regnamespace AS ours, CASE grantee WHEN 0 THEN 'PUBLIC' ELSE pg_get_userbyid(grantee) END AS grantee, privilege_type, is_grantable FROM (${GRANTS}) x`, [SCHEMA]);
    expect(rows.filter((r) => r.is_grantable)).toEqual([]);
    // Rights of a role on our own tables and functions were compared above; everything else is listed, system objects too.
    expect(rows.filter((r) => r.grantee === "PUBLIC" || !r.ours || !/^(relation|column|function) /.test(r.object))
      .map((r) => `${short(r.grantee)}: ${r.privilege_type} on ${r.object.replace(` ${SCHEMA}`, "")}`).sort()).toEqual([...OTHER_RIGHTS].sort());
    // PostgreSQL's own tables and functions: exactly the rights they were installed with.
    expect((await admin.query(`SELECT o.name FROM (SELECT oid, 'pg_class'::regclass AS kind, relname AS name, relnamespace AS ns, relacl AS acl FROM pg_class
        UNION ALL SELECT oid, 'pg_proc'::regclass, proname, pronamespace, proacl FROM pg_proc) o
      LEFT JOIN pg_init_privs i ON i.objoid = o.oid AND i.classoid = o.kind AND i.objsubid = 0
      WHERE o.ns = 'pg_catalog'::regnamespace AND o.acl IS DISTINCT FROM i.initprivs`)).rows).toEqual([]);
  });

  it("no role is privileged, no role is a member of another, and no row rule is for PUBLIC", async () => {
    const { rows } = await admin.query("SELECT rolname FROM pg_roles WHERE rolname = ANY($1) AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication OR rolinherit)", [Object.values(ROLE)]);
    expect(rows).toEqual([]);
    expect((await admin.query("SELECT r.rolname FROM pg_auth_members m JOIN pg_roles r ON r.oid IN (m.roleid, m.member) WHERE r.rolname = ANY($1)", [Object.values(ROLE)])).rows).toEqual([]);
    expect((await admin.query("SELECT polname FROM pg_policy WHERE 0 = ANY(polroles)")).rows).toEqual([]);
  });
});

describe("what is not in the matrix is refused, and leaves nothing behind", () => {
  /** Every statement `role` must not be able to run, from the columns and rights in RELATIONS. */
  function forbidden(role: RoleName): { tables: string[]; views: string[] } {
    const out = { tables: [] as string[], views: [] as string[] };
    for (const [name, answer] of Object.entries(RELATIONS)) {
      if (answer[role] === "ALL") continue;
      const list = TABLES.includes(name) ? out.tables : out.views;
      /** verb -> the columns it covers */
      const right = new Map([...answer[role].matchAll(/([A-Z]+)(?:\(([^)]*)\))?/g)].map((m) => [m[1], (m[2] ?? answer.columns).split(" ")]));
      const without = (verb: string) => answer.columns.split(" ").filter((column) => !right.get(verb)?.includes(column));
      if (!right.has("SELECT")) list.push(`SELECT count(*) FROM ${name}`);
      if (without("SELECT").length) list.push(`SELECT * FROM ${name}`, `COPY ${name} TO STDOUT`);
      list.push(...without("SELECT").map((c) => `SELECT "${c}" FROM ${name}`));
      if (!right.has("INSERT")) list.push(`INSERT INTO ${name} DEFAULT VALUES`);
      list.push(...without("INSERT").map((c) => `INSERT INTO ${name} ("${c}") VALUES (DEFAULT)`));
      list.push(...without("UPDATE").map((c) => `UPDATE ${name} SET "${c}" = DEFAULT`));
      if (!right.has("UPDATE")) list.push(`SELECT 1 FROM ${name} FOR UPDATE`);
      if (!right.has("DELETE")) list.push(`DELETE FROM ${name}`);
      if (!right.has("TRUNCATE")) list.push(`TRUNCATE ${name} CASCADE`);
    }
    return out;
  }

  it.each(ROLE_NAMES)("%s: every forbidden read and write on every table, column, view and function", async (role) => {
    const before = await state();
    const { tables, views } = forbidden(role);
    // The owner may do everything to its tables and functions: only the two views are left to refuse.
    expect(role === "owner" ? views.length : tables.length).toBeGreaterThan(role === "owner" ? 10 : 40);
    expect(await notRefused(role, tables, ["42501"], true)).toEqual([]);
    // A view of counts cannot be written at all: PostgreSQL may say so (55000, 42809, 0A000) before it looks at rights.
    expect(await notRefused(role, views, ["42501", "55000", "42809", "0A000"], true)).toEqual([]);
    const calls = Object.entries(FUNCTIONS).filter(([, roles]) => !roles.includes(role)).map(([name]) =>
      `SELECT ${CALLS[name.split("(")[0]] ?? name}`);
    if (role !== "owner") expect(calls.length).toBeGreaterThan(2);
    expect(await notRefused(role, calls, ["42501"], true)).toEqual([]);
    expect(await state()).toEqual(before);
  });

  // The owner's own schema and tables are left out for the owner: it may change them and lift their row security.
  it.each(ROLE_NAMES)("%s: cannot become another role, raise itself, create or change an object, or step around row security", async (role) => {
    const before = await state();
    const superuser = (await admin.query("SELECT quote_ident(current_user) AS name")).rows[0].name as string;
    const others = [superuser, ...ROLE_NAMES.filter((name) => name !== role).map((name) => ROLE[name])];
    expect(await notRefused(role, [
      ...others.map((name) => `SET ROLE ${name}`),
      ...(role === "viewowner" ? [] : others.map((name) => `SET SESSION AUTHORIZATION ${name}`)), // it is a superuser's session here
      ...others.map((name) => `GRANT ${name} TO ${ROLE[role]}`),
      `ALTER ROLE ${ROLE[role]} BYPASSRLS`, `ALTER ROLE ${ROLE[role]} SUPERUSER`, "CREATE ROLE t_rm_new", "CREATE DATABASE t_rm_new",
      ...(role === "owner" ? ["public"] : [SCHEMA, "public"]).flatMap((schema) => [
        `CREATE TABLE ${schema}.t_new (x int)`, `CREATE VIEW ${schema}.t_new AS SELECT 1 AS x`, `CREATE SEQUENCE ${schema}.t_new`,
        `CREATE TYPE ${schema}.t_new AS ENUM ('x')`, `CREATE FUNCTION ${schema}.t_new() RETURNS int LANGUAGE sql AS 'SELECT 1'`,
      ]),
      "CREATE SCHEMA t_new", "CREATE TEMP TABLE t_new (x int)", "SET session_replication_role = replica",
      ...(role === "owner" ? [] : TABLES).flatMap((table) => [
        `ALTER TABLE ${table} DISABLE ROW LEVEL SECURITY`, `ALTER TABLE ${table} NO FORCE ROW LEVEL SECURITY`, `DROP TABLE ${table} CASCADE`,
        `ALTER TABLE ${table} ADD COLUMN x int`, `CREATE POLICY t_new ON ${table} USING (true)`, `CREATE INDEX ON ${table} ((1))`,
        `CREATE TRIGGER t_new BEFORE INSERT ON ${table} EXECUTE FUNCTION set_lead_retention()`,
      ]),
    ])).toEqual([]);
    // With row_security off PostgreSQL refuses a query that a row rule would have filtered: the rules do apply to this role.
    const readable = TABLES.filter((table) => RELATIONS[table][role].startsWith("SELECT"));
    expect(await notRefused(role, readable.map((table) => `SET row_security = off; SELECT count(*) FROM ${table}`))).toEqual([]);
    expect(await state()).toEqual(before);
  });

  it("the table owner sees no row where row security is forced", async () => {
    const forced = TABLES.filter((table) => RELATIONS[table].rowSecurity === "forced");
    const counts = await as("owner", async (client) => {
      const seen: number[] = [];
      for (const table of forced) seen.push((await client.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n);
      return seen;
    });
    expect(counts).toEqual(forced.map(() => 0));
  });

  it("the mail role's own rights stop at its row rules: it cannot set a request to proven, touch a proven one, or delete the queue row of a live record (ways around: STILL_OPEN)", async () => {
    const before = await state();
    expect(await notRefused("mail", [
      "UPDATE data_requests SET verification_state = 'verified', verification_token_hash = NULL WHERE verification_state = 'pending'",
    ])).toEqual([]);
    const changed = await as("mail", async (client) => [
      (await client.query("UPDATE data_requests SET purge_at = now() + interval '1 day' WHERE verification_state = 'verified'")).rowCount,
      (await client.query("DELETE FROM event_outbox")).rowCount, // a live lead, a pending request and a staff notice
    ]);
    expect(changed).toEqual([0, 0]);
    expect(await state()).toEqual(before);
  });

  it("another product's tables in the same database are out of reach for every role", async () => {
    await admin.query("CREATE SCHEMA t_rm_other; CREATE TABLE t_rm_other.people AS SELECT 'someone'::text AS name; GRANT ALL ON t_rm_other.people TO PUBLIC");
    try {
      for (const role of ROLE_NAMES) {
        expect(await notRefused(role, ["SELECT * FROM t_rm_other.people", "UPDATE t_rm_other.people SET name = 'x'", "DELETE FROM t_rm_other.people"])).toEqual([]);
      }
      expect((await admin.query("SELECT name FROM t_rm_other.people")).rows).toEqual([{ name: "someone" }]);
    } finally {
      await admin.query("DROP SCHEMA t_rm_other CASCADE");
    }
  });
});

describe("what the right alone would allow and a row rule or guard refuses (0020)", () => {
  /** One at a time, each rolled back. */
  async function tryAll(list: ReadonlyArray<{ role: RoleName; probe: string }>): Promise<string[]> {
    const results: string[] = [];
    for (const { role, probe } of list) {
      await as(role, async (client) => {
        await client.query("BEGIN");
        const result = await client.query(probe).then((r) => (r.rowCount ? "works" : "no row"),
          (error) => (error.code === "42501" && error.message.startsWith("permission denied") ? "no right at all" : error.code));
        await client.query("ROLLBACK");
        results.push(`${role}: ${probe} -> ${result}`);
      });
    }
    return results;
  }

  it("each is refused, by the rule and not for want of a right, and nothing changes", async () => {
    const before = await state();
    expect(await tryAll(ROW_RULES)).toEqual(ROW_RULES.map(({ role, probe, code }) => `${role}: ${probe} -> ${code}`));
    expect(await state()).toEqual(before);
  });

  it("what is still open is named, and still works today", async () => {
    const before = await state();
    expect(await tryAll(STILL_OPEN)).toEqual(STILL_OPEN.map(({ role, probe }) => `${role}: ${probe} -> works`));
    expect(await state()).toEqual(before);
  });
});

describe("migration 0020 itself", () => {
  const sql = readFileSync(path.resolve(import.meta.dirname, "../db/migrations/0020_narrow_database_rights.sql"), "utf8");
  const rollback = [...sql.matchAll(/^-- {3}((?:SET LOCAL|LOCK TABLE|DROP|GRANT) .*)$/gm)].map((m) => m[1]).join("\n")
    .replaceAll("<intake role>", ROLE.intake).replaceAll("<mail role>", ROLE.mail).replaceAll("<view owner role>", ROLE.viewowner);
  const settings = (roles: Partial<Record<RoleName, string>> = {}) => (["intake", "mail", "purge", "count", "viewowner"] as const).map((name) =>
    `SELECT set_config('yulalab.${name === "viewowner" ? "view_owner" : name}_role', '${roles[name] ?? ROLE[name]}', true);`).join("\n");
  /** As the table owner, in one transaction, like the runner. */
  const run = (text: string, roles?: Partial<Record<RoleName, string>>) => as("owner", (client) => client.query(`BEGIN; ${settings(roles)} ${text}; COMMIT`));
  /** Rights, rules, guards and functions by name, whatever their order or number inside PostgreSQL. */
  const rights = async () => (await admin.query(
    `SELECT string_agg(line, E'\\n' ORDER BY line COLLATE "C") AS all FROM (
       SELECT concat_ws(' ', c.relname, '-', acl.grantee::regrole, acl.privilege_type) AS line FROM pg_class c, aclexplode(c.relacl) acl WHERE c.relnamespace = $1::regnamespace
       UNION ALL SELECT concat_ws(' ', c.relname, a.attname, acl.grantee::regrole, acl.privilege_type) FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid, aclexplode(a.attacl) acl WHERE c.relnamespace = $1::regnamespace
       UNION ALL SELECT concat_ws(' ', polrelid::regclass, polname, polcmd, polpermissive, polroles::regrole[], pg_get_expr(polqual, polrelid), pg_get_expr(polwithcheck, polrelid)) FROM pg_policy
       UNION ALL SELECT pg_get_triggerdef(oid) FROM pg_trigger WHERE NOT tgisinternal
       UNION ALL SELECT concat_ws(' ', oid::regprocedure, proacl, prosrc) FROM pg_proc WHERE pronamespace = $1::regnamespace) x`, [SCHEMA])).rows[0].all as string;

  it("runs again without a change, and its written rollback gives back exactly the wider rights; then it applies again", async () => {
    const applied = await rights();
    // 0021 gives the mail role one more right on the leads, 0023 and 0024 the view owner more columns; 0020 takes them back.
    // 0027 took the counting from the forms' login; 0020 gives it back. So they run after it (as migration-order.json says).
    const again = `${sql}; GRANT SELECT (display_locale) ON leads TO ${ROLE.mail}; GRANT SELECT (verification_token_hash, product) ON data_requests TO ${ROLE.viewowner}; GRANT SELECT (created_at, event_name, product_slug, session_id_hash) ON attributions TO ${ROLE.viewowner}; REVOKE INSERT ON attributions FROM ${ROLE.intake}`;
    await run(again);
    expect(await rights()).toBe(applied);
    expect(rollback.split("\n")).toHaveLength(14);
    await run(rollback);
    const wide = await rights();
    expect(wide).not.toMatch(/guard|new_only|due_only/);
    const has = async (role: RoleName, table: string, right: string) =>
      (await admin.query("SELECT has_table_privilege($1, $2, $3) AS ok", [ROLE[role], table, right])).rows[0].ok as boolean;
    expect([await has("intake", "leads", "UPDATE"), await has("mail", "leads", "SELECT"), await has("viewowner", "leads", "SELECT"), await has("mail", "leads", "UPDATE")])
      .toEqual([true, true, true, false]);
    await run(again);
    expect(await rights()).toBe(applied);
  });

  it("stops with nothing changed: a wrong role name, a missing 0018 or 0019, a right from elsewhere, a busy table, no transaction", async () => {
    const applied = await rights();
    await expect(run(sql, { mail: ROLE.purge })).rejects.toThrow("does not name the role");
    await expect(run(sql, { intake: ROLE.mail })).rejects.toThrow("does not name the role");
    await expect(run(sql, { viewowner: ROLE.count })).rejects.toThrow("does not name the role");
    await expect(run(sql, { purge: "t_rm_nobody" })).rejects.toThrow("must name existing roles");
    await expect(run(`DROP POLICY yulalab_purge_ended_only ON request_gate_buckets; ${sql}`)).rejects.toThrow("apply 0018 before 0020");
    await expect(run(`ALTER TABLE data_requests RENAME display_locale TO x; ${sql}`)).rejects.toThrow("apply 0019 before 0020");
    await expect(run(`GRANT SELECT (email) ON leads TO PUBLIC; ${sql}`)).rejects.toThrow("still holds a wider right");
    await expect(as("owner", async (client) => {
      await client.query(settings());
      await client.query("SELECT set_config('yulalab.one_transaction_0020', 'on', true)");
      await client.query(sql.slice(sql.indexOf("DO $mig$")));
    })).rejects.toThrow("in one transaction"); // as psql does without --single-transaction
    const reader = await admin.connect();
    try {
      await reader.query("BEGIN; SELECT 1 FROM data_requests"); // a backup, or a form that is being stored
      const started = Date.now();
      await expect(run(sql)).rejects.toMatchObject({ code: "55P03" });
      await expect(run(rollback)).rejects.toMatchObject({ code: "55P03" });
      expect(Date.now() - started).toBeLessThan(3_000);
    } finally {
      await reader.query("ROLLBACK");
      reader.release();
    }
    expect(await rights()).toBe(applied);
  });

  it("a superuser can still repair a request by hand", async () => {
    const client = await admin.connect();
    try {
      await client.query("BEGIN");
      expect((await client.query("UPDATE data_requests SET verification_token_hash = repeat('9', 64), purge_at = now() + interval '60 days' WHERE verification_state = 'pending'")).rowCount).toBe(2);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });
});

// Last in the file: it empties the tables.
describe("the site's own functions, each as the role it logs in with", () => {
  it("forms, gate, proof, mails, verification, completion and the two counts all work with these rights", async () => {
    for (const key of ["fromEmail", "fromName", "replyToEmail", "internalAddress"] as const) vi.stubEnv(MAIL_IDENTITY_ENV[key], APPROVED_MAIL_IDENTITY[key]);
    for (const [key, value] of Object.entries(FAKE_TEMPLATE_IDS)) vi.stubEnv(key, value);
    vi.stubEnv(DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV, "k1");
    vi.stubEnv(DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV, "test-only-current-data-request-secret-32-bytes");
    await admin.query("TRUNCATE leads, event_outbox, data_requests CASCADE");
    const { intake, mail } = pools;
    const now = new Date();
    await recordAttribution(pools.tally, { v: 1, session: "s".repeat(32), event: "home_primary_cta", locale: "tr", page: "/tr" } as never, { now, secret: "x".repeat(32) });
    const lead = { name: "Ada", email: "ada@example.test", intent: "studio", message: "hello", locale: "en", displayLocale: "de" } as const;
    const { receiptId } = await createLead(intake, lead, { now });
    expect((await createLead(intake, lead, { now })).receiptId).toBe(receiptId);
    resetRequestGateCache();
    await admin.query("UPDATE request_gate_buckets SET window_start = now() - interval '2 hours', expires_at = now() - interval '1 hour' WHERE scope = 'seed'");
    const rule = { scope: "t_rm", limit: 1, windowSeconds: 60 };
    expect(await consumeRequestGate(intake, "203.0.113.7", [rule], { now })).toMatchObject({ allowed: true });
    expect(await consumeRequestGate(intake, "203.0.113.7", [rule], { now })).toMatchObject({ allowed: false });
    await vi.waitFor(async () => // the sweep of ended counters
      expect((await admin.query("SELECT 1 FROM request_gate_buckets WHERE scope = 'seed'")).rowCount).toBe(0));
    expect([await claimOnce(intake, "t_once", "proof", 60, { now }), await claimOnce(intake, "t_once", "proof", 60, { now })]).toEqual([true, false]);

    const file = (product?: DataRequestInput["product"]) =>
      createDataRequest(intake, { email: "eve@example.test", requestType: "delete", displayLocale: "de", ...(product ? { product } : {}) }, { now });
    const { token } = await file("lifeos");
    expect((await file("lifeos")).token).toBe(token);
    const expired = await file();
    expect((await admin.query("SELECT display_locale FROM leads UNION ALL SELECT display_locale FROM data_requests")).rows).toEqual(Array(3).fill({ display_locale: "de" }));
    await admin.query("UPDATE data_requests SET created_at = now() - interval '40 days', verification_queue_expires_at = now() - interval '1 day' WHERE product IS NULL");
    await raiseAlert(intake, now);
    const provider = syntheticMailProvider({ withLookup: false });
    const log = [vi.spyOn(console, "error"), vi.spyOn(console, "warn")].map((spy) => spy.mockImplementation(() => {}));
    try {
      // The lead note, the verification mail and the summary go out; dropped are the request that ran out in the queue and the place of the one sent again.
      expect(await drainWithLease(mail, provider.transport)).toMatchObject({ delivered: 3, dropped: 2, digests: 1, failed: 0, aborted: false });
    } finally {
      log.forEach((spy) => spy.mockRestore());
    }
    expect(await verifyDataRequest(intake, expired.token, { now: new Date() })).toEqual({ verified: false });
    expect(await verifyDataRequest(intake, token, { now: new Date() })).toEqual({ verified: true });
    const { id } = (await admin.query("SELECT id FROM data_requests WHERE verification_state = 'verified'")).rows[0];
    await admin.query("UPDATE data_request_completion_key SET proof_sha256 = encode(sha256(convert_to($1, 'UTF8')), 'hex')", [completionProof("test-credential-not-real")]);
    expect(await completeDataRequest(intake, { requestId: id, assignedTo: "staff-1", product: "lifeos", credential: "test-credential-not-real" }, {
      now: new Date(),
      env: { DATA_REQUEST_COMPLETION_SECRET: "test-credential-not-real", DATA_REQUEST_COMPLETION_EXPIRES_AT: new Date(Date.now() + 3_600_000).toISOString() },
    })).toBe(true);
    // The two counting views, read by the roles that use them, through the narrower view owner.
    expect((await pools.count.query(`SELECT count(*)::int AS n FROM ${SCHEMA}.purge_pending_counts`)).rows[0].n).toBe(10);
    expect((await pools.purge.query("SELECT target FROM purge_expired(true)")).rowCount).toBe(10);
  });
});
