import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createDataRequest } from "@/server/data-requests";
import { DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV, DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV } from "@/server/data-request-token";
import { getPool, resetPool } from "@/server/db";
import { createLead } from "@/server/leads";
import { drainWithLease } from "@/server/mail";
import { APPROVED_MAIL_IDENTITY, MAIL_IDENTITY_ENV } from "@/server/mail-identity";
import { claimOnce } from "@/server/once-claim";
import { consumeRequestGate, resetRequestGateCache } from "@/server/request-gate";
import { testDatabaseUrl } from "./helpers/attribution-db";
import { FUNCTIONS, RELATIONS } from "./helpers/db-role-matrix";
import { FAKE_TEMPLATE_IDS, installFakeTemplateIds } from "./helpers/fake-template-ids";
import { retryOnDeadlockVictim } from "./helpers/psql-deadlock-retry";
import { syntheticMailProvider } from "./helpers/synthetic-mail-provider";

/**
 * YL-052a and YL-054a: a new, empty database is prepared, migrated and given its accesses with the files of db/operations
 * only, by an admin that is NOT a superuser (as at a provider). Then the rights table has to be green, red for every
 * difference, and each narrow access may do its one thing and nothing else.
 *
 * After a new migration: `node scripts/db/empty-target.mjs write`, run this file with -u, and READ the diff of
 * db/operations/expected-definitions.json (a wider row rule shows there) and docs/operations/empty-target-state.txt.
 */
vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });
const ROOT = path.resolve(import.meta.dirname, "..");
const DB = "t_er_db";
const SCHEMA = "t_er";
const ADMIN = "t_er_admin";
const SITE = { owner: "t_er_owner", viewowner: "t_er_viewowner", intake: "t_er_intake", mail: "t_er_mail", purge: "t_er_purge", count: "t_er_count", tally: "t_er_tally" };
const NARROW = { backup: "t_er_backup", plan: "t_er_plan" };
const FILES = (JSON.parse(readFileSync(path.join(ROOT, "db/operations/migration-order.json"), "utf8")) as { order: { file: string }[] }).order.map((e) => e.file.slice(0, -4));
const EXTRA = "t_er_extra";
const variable = (kind: string) => (kind === "viewowner" ? "view_owner_role" : `${kind}_role`);

let root: Client; // superuser, own database
let admin: Client; // superuser inside the target database: seeds, breaks and repairs

installFakeTemplateIds();
const url = (user?: string, db = DB) => {
  const parsed = new URL(testDatabaseUrl(SCHEMA));
  parsed.pathname = `/${db}`;
  parsed.searchParams.delete("options");
  if (user) Object.assign(parsed, { username: user, password: "" });
  return parsed.toString();
};
function psql(user: string | undefined, file: string, vars: Record<string, string>, extra: string[] = []) {
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("PG"))), PGOPTIONS: "-c client_min_messages=warning" } as unknown as NodeJS.ProcessEnv;
  return retryOnDeadlockVictim(() => spawnSync("psql", [url(user), "--no-psqlrc", "-q", "--set=VERBOSITY=verbose", ...extra,
    ...Object.entries({ schema: SCHEMA, ...vars }).map(([k, v]) => `--set=${k}=${v}`), "--file", path.join(ROOT, "db/operations", file)], { encoding: "utf8", cwd: ROOT, env, timeout: 60_000 }));
}
const siteVars = Object.fromEntries(Object.entries(SITE).map(([kind, name]) => [variable(kind), name]));
const allVars: Record<string, string> = { ...siteVars, backup_role: NARROW.backup, plan_role: NARROW.plan, admin_role: ADMIN };
const later = () => ({ ...siteVars, admin_role: ADMIN, known: allVars.known }); // once backup and plan are gone

type Line = { result: string; section: string; object: string; role: string; expected: string; actual: string };
/** Runs the rights table, as the plan role. */
function rights(vars: Record<string, string> = allVars, user: string = NARROW.plan, first: string[] = []) {
  const run = psql(user, "read-effective-rights.sql", vars, ["--no-align", "--field-separator=\u001f", "--record-separator=\u001e", "--pset=footer=off", ...first]);
  const lines = run.stdout.split("\u001e").map((row) => row.trimStart().split("\u001f")).filter((row) => row.length === 6).slice(1)
    .map(([result, section, object, role, expected, actual]): Line => ({ result, section, object, role, expected, actual }));
  return { status: run.status, stderr: run.stderr, lines, red: lines.filter((l) => l.result === "RED").map((l) => `${l.section} | ${l.object} | ${l.role}`) };
}
/** The outcome of each statement for a real login; its read-only default is switched off first, so only a missing right refuses. */
async function outcomes(user: string, statements: string[]): Promise<string[]> {
  const client = new Client({ connectionString: url(user) });
  await client.connect();
  const out: string[] = [];
  try {
    await client.query(`SET default_transaction_read_only = off; SET search_path = ${SCHEMA}`);
    for (const sql of statements) out.push(await client.query(sql).then(() => "works", (e: { code?: string }) => e.code ?? String(e)));
  } finally {
    await client.end();
  }
  return out;
}
const dropRoles = async () => {
  for (const role of [...Object.values(SITE), ...Object.values(NARROW), EXTRA, ADMIN]) await root.query(`DROP ROLE IF EXISTS ${role}`);
};
let applied: ReturnType<typeof psql>;
const RECORDED_BODIES: Record<string, string> = JSON.parse(readFileSync(path.join(ROOT, "db/operations/expected-definitions.json"), "utf8"))["view body"];
let major: number;
let isRecorded: boolean;
/** The view bodies as this server prints them, straight after the migrations. */
let freshBodies: Record<string, string>;

beforeAll(async () => {
  expect(["localhost", "127.0.0.1", "[::1]"]).toContain(new URL(testDatabaseUrl(SCHEMA)).hostname); // drops a database by name
  root = new Client({ connectionString: testDatabaseUrl("public") });
  await root.connect();
  await root.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
  await dropRoles();
  await root.query(`CREATE ROLE ${ADMIN} LOGIN NOSUPERUSER CREATEROLE BYPASSRLS`);
  await root.query(`CREATE DATABASE ${DB} OWNER ${ADMIN}`);
  admin = new Client({ connectionString: url() });
  await admin.connect();
  await admin.query(`SET search_path = ${SCHEMA}`);
  const run = (file: string, vars: Record<string, string>) => {
    const result = psql(ADMIN, file, vars);
    expect(result.stderr).toBe("");
    expect(result.status, file).toBe(0);
    return result;
  };
  run("prepare-empty-target.sql", siteVars);
  run("access-plan.sql", { owner_role: SITE.owner, plan_role: NARROW.plan }); // before the first migration: no ledger yet
  applied = run("apply-empty-target.sql", siteVars);
  run("access-plan.sql", { owner_role: SITE.owner, plan_role: NARROW.plan }); // again, now with the ledger
  for (let i = 0; i < 2; i++) run("access-backup.sql", { owner_role: SITE.owner, backup_role: NARROW.backup }); // may be repeated
  // Whoever is on this test server already (its superuser, roles of other tests) is not the subject here.
  allVars.known = rights().lines.filter((l) => l.section === "other role with power" && !l.object.startsWith("t_er_")).map((l) => l.actual).join(";");
  major = (await admin.query("SELECT current_setting('server_version_num')::int / 10000 AS major")).rows[0].major;
  isRecorded = Object.keys(RECORDED_BODIES).some((key) => key.startsWith(`${major} `));
  freshBodies = Object.fromEntries(rights().lines.filter((l) => l.section === "view body").map((l) => [l.object, l.actual]));
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await admin?.end();
  await root.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
  await dropRoles();
  await root.end();
});

describe("the order on an empty database", () => {
  it("runs every migration in the canonical order, with the recorded line of state before and after each", async () => {
    const steps = applied.stdout.trimEnd().split("\n");
    expect(steps.pop()).toMatch(/^done/);
    expect(steps.map((line) => line.split(" ")[0]), "run: node scripts/db/empty-target.mjs write").toEqual(["before", ...FILES]);
    await expect(`${steps.join("\n")}\n`).toMatchFileSnapshot("../docs/operations/empty-target-state.txt");
    const made = Object.entries(RELATIONS).filter(([name]) => name !== "yulalab_migration_runner_ledger").map(([, answer]) => answer);
    const tables = made.filter((answer) => answer.viewowner !== "ALL");
    expect(steps.at(-1)).toContain(` tables ${tables.length} columns ${tables.flatMap((t) => t.columns.split(" ")).length} forced ${tables.filter((t) => t.rowSecurity === "forced").length} views ${made.length - tables.length} functions ${Object.keys(FUNCTIONS).length} `);
  });

  it("the plan access reads the state: every file is applied (0004_studio leaves no trace of its own)", () => {
    const run = spawnSync("psql", [url(NARROW.plan), "--no-psqlrc", "-q", "--csv", "--file", path.join(ROOT, "db/operations/read-live-state.sql")],
      { encoding: "utf8", env: { ...process.env, PGOPTIONS: `-c search_path=${SCHEMA}` } });
    expect(run.status, run.stderr).toBe(0);
    const state = Object.fromEntries([...run.stdout.matchAll(/^\d+,(\d{4}_\w+)\.sql,([^,]+),/gm)].map((m) => [m[1], m[2]]));
    expect(state).toEqual(Object.fromEntries(FILES.map((f) => [f, f === "0004_studio_qualified_event" ? "belirsiz" : "uygulanmış"])));
  });

  it("refuses a database that is not empty, before it changes anything", () => {
    for (const [file, message] of [["apply-empty-target.sql", "not empty"], ["prepare-empty-target.sql", "is not empty, it holds"]]) {
      const run = psql(ADMIN, file, siteVars);
      expect([run.status, run.stderr]).toEqual([3, expect.stringContaining(message)]);
    }
    expect(rights().status).toBe(0);
  });
});

describe("the rights table", () => {
  it("row rules, triggers, function bodies and what the views read are the recorded ones", async () => {
    const recorded: Record<string, Record<string, string>> = {};
    const sections = ["foreign key", "function body", "row rule", "trigger", "view body", "view reads"];
    for (const l of rights().lines) if (sections.includes(l.section) && l.actual !== "(missing)") (recorded[l.section] ??= {})[l.object] = l.actual;
    expect(Object.keys(recorded).sort()).toEqual(sections);
    // Another major version may print a view differently: this server's bodies are compared with the record of its version only
    // (the two tests on view bodies below do the rest). To record this version as well, add the two lines printed here to the file.
    expect(recorded["view body"]).toEqual(freshBodies);
    if (!isRecorded) console.info(`view bodies of PostgreSQL ${major}, not recorded yet: ${JSON.stringify(freshBodies)}`);
    recorded["view body"] = { ...RECORDED_BODIES, ...(isRecorded || Object.keys(RECORDED_BODIES).length === 0 ? freshBodies : {}) };
    await expect(`${JSON.stringify(recorded, null, 2)}\n`).toMatchFileSnapshot("../db/operations/expected-definitions.json");
  });

  it("is green on the right state, with a line for every table and role of tests/helpers/db-role-matrix.ts", () => {
    const { status, lines, red } = rights();
    expect(red).toEqual([]);
    expect(status).toBe(0);
    const table = Object.fromEntries(lines.filter((l) => l.section === "right" && l.role in SITE).map((l) => [`${l.object} ${l.role}`, l.expected]));
    const matrix = Object.entries(RELATIONS).filter(([name]) => name !== "yulalab_migration_runner_ledger") // the runner's own; not on this way
      .flatMap(([name, answer]) => Object.keys(SITE).map((kind) => [`${name} ${kind}`, answer[kind as keyof typeof SITE]]));
    expect(table).toEqual(Object.fromEntries(matrix));
  });

  const s = SCHEMA;
  const rule = `CREATE POLICY yulalab_mail_update ON ${s}.data_requests FOR UPDATE TO ${SITE.mail} USING (verification_state = 'pending') WITH CHECK`;
  // [what is wrong, how it gets wrong, how it is repaired, the red line]
  it.each([
    ["one right too many", `GRANT SELECT ON ${s}.leads TO ${SITE.count}`, `REVOKE SELECT ON ${s}.leads FROM ${SITE.count}`, "right | leads | count"],
    ["one column too many", `GRANT UPDATE (payload_json) ON ${s}.event_outbox TO ${SITE.mail}`, `REVOKE UPDATE (payload_json) ON ${s}.event_outbox FROM ${SITE.mail}`, "right | event_outbox | mail"],
    ["one right missing", `REVOKE INSERT ON ${s}.event_outbox FROM ${SITE.intake}`, `GRANT INSERT (event_type, aggregate_id, payload_json, created_at) ON ${s}.event_outbox TO ${SITE.intake}`, "right | event_outbox | intake"],
    ["a right through PUBLIC", `GRANT SELECT ON ${s}.leads TO PUBLIC`, `REVOKE SELECT ON ${s}.leads FROM PUBLIC`, "right | held by any other role or PUBLIC, or may be passed on | "],
    ["a right that may be passed on", `GRANT SELECT (id) ON ${s}.leads TO ${SITE.mail} WITH GRANT OPTION`, `REVOKE GRANT OPTION FOR SELECT (id) ON ${s}.leads FROM ${SITE.mail}`, "right | held by any other role or PUBLIC, or may be passed on | "],
    ["wrong owner of a table", `ALTER TABLE ${s}.leads OWNER TO ${ADMIN}`, `ALTER TABLE ${s}.leads OWNER TO ${SITE.owner}`, "object | leads | "],
    ["wrong owner of a view", `ALTER VIEW ${s}.purge_pending_counts OWNER TO ${SITE.owner}`, `ALTER VIEW ${s}.purge_pending_counts OWNER TO ${SITE.viewowner}`, "object | purge_pending_counts | "],
    ["a foreign schema first in a role's path", `ALTER ROLE ${SITE.mail} IN DATABASE ${DB} SET search_path = other, ${s}`, `ALTER ROLE ${SITE.mail} IN DATABASE ${DB} RESET search_path`, `role setting | ${SITE.mail} | mail`],
    ["a foreign schema first in the database's path", `ALTER DATABASE ${DB} SET search_path = other, ${s}`, `ALTER DATABASE ${DB} RESET search_path`, "search path | settings of the database, or of all roles | "],
    ["a schema that \"$user\" puts first", `CREATE SCHEMA ${SITE.intake}`, `DROP SCHEMA ${SITE.intake}`, 'search path | schema with the name of a role ("$user" puts it first) | '],
    ["row rules not forced", `ALTER TABLE ${s}.leads NO FORCE ROW LEVEL SECURITY`, `ALTER TABLE ${s}.leads FORCE ROW LEVEL SECURITY`, "object | leads | "],
    ["a wider row rule", `DROP POLICY yulalab_mail_update ON ${s}.data_requests; ${rule} (true)`, `DROP POLICY yulalab_mail_update ON ${s}.data_requests; ${rule} (verification_state IN ('pending', 'expired'))`, "row rule | data_requests.yulalab_mail_update | "],
    ["an additional row rule", `CREATE POLICY more ON ${s}.leads TO PUBLIC USING (true)`, `DROP POLICY more ON ${s}.leads`, "row rule | leads.more | "],
    ["a membership", `GRANT ${SITE.purge} TO ${SITE.mail} WITH INHERIT FALSE`, `REVOKE ${SITE.purge} FROM ${SITE.mail}`, "membership | in or of one of the roles | "],
    ["a built-in role that reads everything", `GRANT pg_read_all_data TO ${SITE.count} WITH INHERIT TRUE`, `REVOKE pg_read_all_data FROM ${SITE.count}`, "right | leads | count"],
    ["the admin keeps SET on a role", `GRANT ${SITE.owner} TO ${ADMIN} WITH SET TRUE`, `REVOKE ${SITE.owner} FROM ${ADMIN} GRANTED BY CURRENT_USER; GRANT ${SITE.owner} TO ${ADMIN} WITH ADMIN TRUE, INHERIT FALSE, SET FALSE`, "membership | in or of one of the roles | "],
    ["a role past the row rules", `ALTER ROLE ${SITE.mail} BYPASSRLS`, `ALTER ROLE ${SITE.mail} NOBYPASSRLS`, `role | ${SITE.mail} | mail`],
    ["no connection limit", `ALTER ROLE ${SITE.intake} CONNECTION LIMIT -1`, `ALTER ROLE ${SITE.intake} CONNECTION LIMIT 20`, `connection limit | ${SITE.intake} | intake`],
    ["temporary tables", `GRANT TEMPORARY ON DATABASE ${DB} TO PUBLIC`, `REVOKE TEMPORARY ON DATABASE ${DB} FROM PUBLIC`, `database | ${DB} | count`],
    ["CREATE on the schema", `GRANT CREATE ON SCHEMA ${s} TO ${SITE.intake}`, `REVOKE CREATE ON SCHEMA ${s} FROM ${SITE.intake}`, "schema | all that can be used | intake"],
    ["the purge function for everybody", `GRANT EXECUTE ON FUNCTION ${s}.purge_expired(boolean, timestamptz) TO PUBLIC`, `REVOKE EXECUTE ON FUNCTION ${s}.purge_expired(boolean, timestamptz) FROM PUBLIC`, "function | purge_expired(boolean,timestamp with time zone) | "],
    ["a function with its owner's rights", `ALTER FUNCTION ${s}.set_lead_retention() SECURITY DEFINER`, `ALTER FUNCTION ${s}.set_lead_retention() SECURITY INVOKER`, "function | set_lead_retention() | "],
    ["a function of the view owner with its caller's rights", `ALTER FUNCTION ${s}.verify_data_request(text) SECURITY INVOKER`, `ALTER FUNCTION ${s}.verify_data_request(text) SECURITY DEFINER`, "function | verify_data_request(text) | "],
    ["a function of the view owner in other hands", `ALTER FUNCTION ${s}.complete_data_request(uuid, text, text, text) OWNER TO ${SITE.owner}`,
      `ALTER FUNCTION ${s}.complete_data_request(uuid, text, text, text) OWNER TO ${SITE.viewowner}`, "function | complete_data_request(uuid,text,text,text) | "],
    ["a table without an answer", `CREATE TABLE ${s}.extra (x int)`, `DROP TABLE ${s}.extra`, "object | extra | "],
    ["a trigger switched off", `ALTER TABLE ${s}.leads DISABLE TRIGGER leads_set_retention`, `ALTER TABLE ${s}.leads ENABLE TRIGGER leads_set_retention`, "trigger | leads.leads_set_retention | "],
    ["a trigger that never runs", `DROP TRIGGER leads_set_retention ON ${s}.leads; CREATE TRIGGER leads_set_retention BEFORE INSERT ON ${s}.leads FOR EACH ROW WHEN (false) EXECUTE FUNCTION ${s}.set_lead_retention()`,
      `DROP TRIGGER leads_set_retention ON ${s}.leads; CREATE TRIGGER leads_set_retention BEFORE INSERT ON ${s}.leads FOR EACH ROW EXECUTE FUNCTION ${s}.set_lead_retention()`, "trigger | leads.leads_set_retention | "],
    ["another function body", `ALTER FUNCTION ${s}.set_outbox_purge() RENAME TO kept; CREATE FUNCTION ${s}.set_outbox_purge() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS 'BEGIN RETURN NEW; END'`,
      `DROP FUNCTION ${s}.set_outbox_purge(); ALTER FUNCTION ${s}.kept() RENAME TO set_outbox_purge`, "function body | set_outbox_purge() | "],
    ["a view that takes a whole row", `CREATE VIEW ${s}.probe WITH (security_barrier) AS SELECT l::text AS target FROM ${s}.leads l`, `DROP VIEW ${s}.probe`, "view reads | probe | "],
    ["a column without an answer", `ALTER TABLE ${s}.leads ADD extra text`, `ALTER TABLE ${s}.leads DROP extra`, "columns | leads | "],
    ["a stranger that may act as the admin", `CREATE ROLE ${EXTRA}; GRANT ${ADMIN} TO ${EXTRA}`, `DROP ROLE ${EXTRA}`, `other role with power | ${EXTRA} | `],
    ["a stranger past the row rules", `CREATE ROLE ${EXTRA} BYPASSRLS`, `DROP ROLE ${EXTRA}`, `other role with power | ${EXTRA} | `],
    ["a stranger with a built-in role", `CREATE ROLE ${EXTRA}; GRANT pg_execute_server_program TO ${EXTRA}`, `DROP ROLE ${EXTRA}`, `other role with power | ${EXTRA} | `],
    ["a view elsewhere that reads our rows", `CREATE VIEW public.probe AS SELECT email FROM ${s}.leads`, "DROP VIEW public.probe", "beside the schema | view or other rule that reads our tables | "],
    ["a table elsewhere that our rows show up in", `CREATE TABLE public.above (email text NOT NULL); ALTER TABLE ${s}.leads INHERIT public.above`, `ALTER TABLE ${s}.leads NO INHERIT public.above; DROP TABLE public.above`,
      "beside the schema | inheritance or partition of our tables | "],
    ["a function elsewhere with a reader's rights", "CREATE FUNCTION public.probe() RETURNS int LANGUAGE sql SECURITY DEFINER AS 'SELECT 1'", "DROP FUNCTION public.probe()", "beside the schema | SECURITY DEFINER function | "],
    ["a function elsewhere with the admin's rights", `CREATE FUNCTION public.probe() RETURNS int LANGUAGE sql SECURITY DEFINER AS 'SELECT 1'; ALTER FUNCTION public.probe() OWNER TO ${ADMIN}`, "DROP FUNCTION public.probe()", "beside the schema | SECURITY DEFINER function | "],
    ["consents that stay when the person is deleted", `ALTER TABLE ${s}.lead_consents DROP CONSTRAINT lead_consents_lead_id_fkey`,
      `ALTER TABLE ${s}.lead_consents ADD CONSTRAINT lead_consents_lead_id_fkey FOREIGN KEY (lead_id) REFERENCES ${s}.leads(id) ON DELETE CASCADE`, "foreign key | lead_consents.lead_consents_lead_id_fkey | "],
    ["an admin with more than it needs", `ALTER ROLE ${ADMIN} REPLICATION`, `ALTER ROLE ${ADMIN} NOREPLICATION`, `other role with power | ${ADMIN} | `],
    ["a stranger that may create objects", `CREATE ROLE ${EXTRA}; GRANT CREATE ON SCHEMA public TO ${EXTRA}`, `REVOKE CREATE ON SCHEMA public FROM ${EXTRA}; DROP ROLE ${EXTRA}`, `other role with power | ${EXTRA} | `],
    ["an event trigger", "CREATE FUNCTION public.probe() RETURNS event_trigger LANGUAGE plpgsql AS 'BEGIN END'; CREATE EVENT TRIGGER t_er_event ON ddl_command_end EXECUTE FUNCTION public.probe()",
      "DROP EVENT TRIGGER t_er_event; DROP FUNCTION public.probe()", "beside the schema | event trigger | "],
    ["a foreign data wrapper", "CREATE FOREIGN DATA WRAPPER t_er_fdw", "DROP FOREIGN DATA WRAPPER t_er_fdw", "beside the schema | foreign server or wrapper | "],
    ["a large object", "SELECT lo_create(424242)", "SELECT lo_unlink(424242)", "beside the schema | large object | "],
    ["a sequence of another product", "CREATE SEQUENCE public.numbers; GRANT USAGE ON SEQUENCE public.numbers TO PUBLIC", "DROP SEQUENCE public.numbers", "outside the schema | tables, sequences, SECURITY DEFINER functions, parameters | mail"],
    ["the password digests, by column", `GRANT SELECT (rolname, rolpassword) ON pg_authid TO ${SITE.mail}`, `REVOKE SELECT (rolname, rolpassword) ON pg_authid FROM ${SITE.mail}`, "system objects | more than PostgreSQL gives to everybody | mail"],
    ["a login that ends by itself", `ALTER ROLE ${SITE.mail} VALID UNTIL '2020-01-01'`, `ALTER ROLE ${SITE.mail} VALID UNTIL 'infinity'`, `role | ${SITE.mail} | mail`],
    ["weaker password digests", `ALTER DATABASE ${DB} SET password_encryption = md5`, `ALTER DATABASE ${DB} RESET password_encryption`, "server setting | password_encryption | "],
    ["rights on tables to come", `ALTER DEFAULT PRIVILEGES FOR ROLE ${SITE.owner} IN SCHEMA ${s} GRANT SELECT ON TABLES TO ${SITE.mail}`, `ALTER DEFAULT PRIVILEGES FOR ROLE ${SITE.owner} IN SCHEMA ${s} REVOKE SELECT ON TABLES FROM ${SITE.mail}`, "default right | for new objects of, or for, one of the roles | "],
    ["a table of another product", "CREATE TABLE public.people (name text); GRANT SELECT ON public.people TO PUBLIC", "DROP TABLE public.people", "outside the schema | tables, sequences, SECURITY DEFINER functions, parameters | mail"],
    ["reading files of the server", `GRANT EXECUTE ON FUNCTION pg_read_file(text) TO ${SITE.mail}`, `REVOKE EXECUTE ON FUNCTION pg_read_file(text) FROM ${SITE.mail}`, "system objects | more than PostgreSQL gives to everybody | mail"],
    ["a publication", "CREATE PUBLICATION t_er_pub FOR ALL TABLES", "DROP PUBLICATION t_er_pub", "publication | sends rows of these tables to another server | "],
  ])("red: %s", async (_name, wrong, repair, line) => {
    await admin.query(wrong);
    try {
      const run = rights();
      expect(run.red).toContain(line);
      expect(run.status).toBe(3);
    } finally {
      await admin.query(repair);
    }
  });

  it("is green again after all of that", () => {
    expect(rights().red).toEqual([]);
  });

  it("the second step of 0023: red until it is named, green when it is, and red when it is named but was not done", async () => {
    const done = { ...allVars, second_step_0023: "done" };
    const notes = "row rule | event_outbox.yulalab_intake_no_staff_notice | ";
    expect(rights(done).red).toEqual(["right | data_requests | intake", notes]);
    const file = "second-step-0023-request-rights.sql";
    const step = psql(SITE.owner, file, { intake_role: SITE.intake, confirm: "new-code-is-live-and-read-back" });
    expect([step.status, step.stderr]).toEqual([0, ""]);
    try {
      expect(rights(done).red).toEqual([]);
      expect(rights().red).toEqual(["right | data_requests | intake", notes]);
    } finally {
      const back = [...readFileSync(path.join(ROOT, "db/operations", file), "utf8").matchAll(/^-- {3}((?:GRANT|DROP) .*;)$/gm)].map((m) => m[1]);
      expect(back).toHaveLength(2);
      await admin.query(back.join("\n").replaceAll("<intake role>", SITE.intake));
    }
    expect(rights().red).toEqual([]);
  });

  it("the paths for Hyperdrive: refused to the owner and for a wrong name, red until named, green when named, and taken back", () => {
    const four = { intake_role: SITE.intake, mail_role: SITE.mail, purge_role: SITE.purge, tally_role: SITE.tally };
    const paths = (vars: Record<string, string> = {}, user: string = ADMIN) => psql(user, "set-role-paths.sql", { ...four, ...vars });
    const lines = (["intake", "mail", "purge", "tally"] as const).map((kind) => `role setting | ${SITE[kind]} | ${kind}`).sort();
    for (const [vars, why] of [
      [{ mail_role: NARROW.backup }, "is not one of the narrow logins"], [{ mail_role: SITE.owner }, "is not one of the narrow logins"], [{ mail_role: "t_er_nobody" }, "is not one of the narrow logins"],
      [{ mail_role: SITE.intake }, "four different logins"], [{ tally_role: SITE.intake }, "four different logins"], [{ schema: "public" }, "does not hold the tables"], [{ remove: "maybe" }, "remove is yes or no"],
    ] as const) {
      const run = paths(vars);
      expect([run.status, run.stdout, run.stderr], JSON.stringify(vars)).toEqual([3, "", expect.stringContaining(why)]);
    }
    expect(paths({}, SITE.owner).stderr).toMatch(/permission denied/);
    expect(rights().red).toEqual([]); // none of that changed anything

    for (let i = 0; i < 2; i++) expect([paths().status, paths().stdout.trim()]).toEqual([0, "done: the four logins find the schema by themselves"]);
    expect(rights().red.sort()).toEqual(lines);
    expect(rights({ ...allVars, role_paths: "done" })).toMatchObject({ status: 0, red: [] });

    expect(paths({ remove: "yes" }).stdout.trim()).toBe("done: the four logins have no path of their own any more");
    expect(rights({ ...allVars, role_paths: "done" }).red.sort()).toEqual(lines);
    expect(rights()).toMatchObject({ status: 0, red: [] });
  });

  it("red: an accepted role that gets one more power", async () => {
    await admin.query(`CREATE ROLE ${EXTRA} BYPASSRLS`);
    try {
      const known = `${allVars.known};${EXTRA}=bypassrls`;
      expect(rights({ ...allVars, known }).red).toEqual([]);
      await admin.query(`GRANT ${ADMIN} TO ${EXTRA}`);
      expect(rights({ ...allVars, known }).red).toEqual([`other role with power | ${EXTRA} | `]);
    } finally {
      await admin.query(`DROP ROLE ${EXTRA}`);
    }
  });

  // Runs on every major version. Where the bodies are recorded (17, 18), a changed one is red word for word against the record.
  // On every version it is also red against the bodies that the migrations made on this very server.
  it("red: a view that counts wrong, read by the same columns", async () => {
    const line = `view body | ${major} purge_pending_counts | `;
    const againstServer = { ...allVars, view_bodies: JSON.stringify(freshBodies) };
    const def = (await admin.query(`SELECT pg_get_viewdef('${s}.purge_pending_counts') AS sql`)).rows[0].sql as string;
    const wrong = def.replace(/<= now\(\)/, "> now()");
    expect(wrong).not.toBe(def);
    expect([rights(againstServer).red, rights().red]).toEqual([[], []]);
    try {
      await admin.query(`CREATE OR REPLACE VIEW ${s}.purge_pending_counts WITH (security_barrier=true) AS ${wrong}`);
      const run = rights(againstServer);
      expect([run.red, run.status]).toEqual([[line], 3]);
      expect(rights().red).toEqual(isRecorded ? [line] : []);
    } finally {
      await admin.query(`CREATE OR REPLACE VIEW ${s}.purge_pending_counts WITH (security_barrier=true) AS ${def}`);
    }
    expect([rights(againstServer).red, rights().red]).toEqual([[], []]);
  });

  it("the bodies of both views are compared: with the record where there is one, otherwise shown for reading, never left out", () => {
    const shown = (vars = allVars) => rights(vars).lines.filter((l) => l.section === "view body").map((l) => [l.object, l.result]);
    const both = (result: string) => ["field_speed_report", "purge_due_ages", "purge_due_schedule", "purge_pending_counts", "visit_full_days"].map((view) => [`${major} ${view}`, result]);
    expect(shown()).toEqual(both(isRecorded ? "ok" : "info"));
    expect(shown({ ...allVars, view_bodies: JSON.stringify(freshBodies) })).toEqual(both("ok"));
    expect(shown({ ...allVars, view_bodies: '{"1 none": "x"}' })).toEqual(both("info")); // what a version without a record sees
  });

  // A stored moment inside a view is printed in the time of the session: the record would only fit servers of one place.
  it("gives the same bodies whatever time the server or the computer goes by", () => {
    for (const zone of ["Europe/Istanbul", "America/New_York", "UTC"]) {
      const { lines, red } = rights(allVars, NARROW.plan, ["-c", `SET TimeZone = '${zone}'`]);
      expect([zone, Object.fromEntries(lines.filter((l) => l.section === "view body").map((l) => [l.object, l.actual])), red]).toEqual([zone, freshBodies, []]);
    }
  });

  it("red: an access that is not named, a role or a schema that does not exist", () => {
    expect(rights({ ...siteVars, known: allVars.known }).red).toEqual(["membership | in or of one of the roles | ", `other role with power | ${ADMIN} | `, `other role with power | ${NARROW.backup} | `, "right | held by any other role or PUBLIC, or may be passed on | "]);
    expect(rights({ ...allVars, mail_role: "t_er_nobody" }).red).toContain("role | t_er_nobody | mail");
    expect(rights({ ...allVars, schema: "t_er_none" }).status).toBe(3);
  });
});

describe("queue and connection", () => {
  it("no more connections than the role's limit", async () => {
    const open = [0, 1, 2].map(() => new Client({ connectionString: url(SITE.count) }));
    try {
      const got = [];
      for (const client of open) got.push(await client.connect().then(() => "open", (e: { code?: string }) => e.code));
      expect(got).toEqual(["open", "open", "53300"]);
    } finally {
      await Promise.all(open.slice(0, 2).map((client) => client.end()));
    }
  });

  it("intake may only put into the queue, mail may only take from it", async () => {
    await admin.query(`INSERT INTO leads (name, email, intent, message, locale, dedupe_key) VALUES ('Ada', 'ada@example.test', 'studio', 'hello', 'tr', repeat('a', 64))`);
    const put = "INSERT INTO event_outbox (event_type, aggregate_id, payload_json) SELECT 'lead_internal_route', gen_random_uuid(), '{}'";
    const take = ["UPDATE event_outbox SET attempts = attempts + 1", "UPDATE event_outbox SET delivered_at = now()", "DELETE FROM event_outbox"];
    expect(await outcomes(SITE.intake, [put, ...take, "SELECT 1 FROM event_outbox FOR UPDATE SKIP LOCKED"])).toEqual(["works", "42501", "42501", "42501", "42501"]);
    expect(await outcomes(SITE.mail, [put, "UPDATE event_outbox SET payload_json = '{}'", "SELECT 1 FROM event_outbox FOR UPDATE SKIP LOCKED", ...take]))
      .toEqual(["42501", "42501", "works", "works", "works", "works"]);
  });

  it("what one request sets does not reach the next one over the same connection", async () => {
    vi.stubEnv("YULA_DATABASE_SCHEMA", SCHEMA);
    for (const role of ["intake", "mail", "purge"] as const) vi.stubEnv(`YULA_${role.toUpperCase()}_DATABASE_URL`, url(SITE[role]));
    for (const key of ["fromEmail", "fromName", "replyToEmail", "internalAddress"] as const) vi.stubEnv(MAIL_IDENTITY_ENV[key], APPROVED_MAIL_IDENTITY[key]);
    for (const [key, value] of Object.entries(FAKE_TEMPLATE_IDS)) vi.stubEnv(key, value);
    vi.stubEnv(DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV, "k1");
    vi.stubEnv(DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV, "test-only-current-data-request-secret-32-bytes");
    /** Everything a connection can carry from one user to the next; the process id proves that it is the same connection. */
    const carried = async (pool: Pool) => (await pool.query(`SELECT pg_backend_pid() AS pid, session_user::text AS login, current_user::text AS acts_as, current_schemas(true)::text AS path,
      (SELECT string_agg(name || '=' || setting, ' ' ORDER BY name) FROM pg_settings WHERE source = 'session') AS settings, (SELECT count(*)::int FROM pg_locks WHERE pid = pg_backend_pid() AND locktype = 'advisory') AS locks,
      (SELECT count(*)::int FROM pg_prepared_statements) AS prepared, (SELECT count(*)::int FROM pg_listening_channels()) AS listening, pg_my_temp_schema()::int AS temp`)).rows[0];
    const [intake, mail] = [await getPool("intake"), await getPool("mail")];
    try {
      const before = [await carried(intake), await carried(mail)];
      expect(before[0]).toMatchObject({ login: SITE.intake, acts_as: SITE.intake, path: `{pg_catalog,${SCHEMA}}`, locks: 0, temp: 0 });
      const now = new Date();
      const lead = { name: "Eve", email: "eve@example.test", intent: "studio", message: "hello", locale: "en" } as const;
      await createLead(intake, lead, { now });
      await expect(createLead(intake, { ...lead, email: "second@example.test", locale: "xx" as never }, { now })).rejects.toThrow(); // a request that fails half-way
      await createDataRequest(intake, { email: "eve@example.test", requestType: "delete" }, { now });
      resetRequestGateCache();
      await consumeRequestGate(intake, "203.0.113.7", [{ scope: "t_er", limit: 5, windowSeconds: 60 }], { now });
      await claimOnce(intake, "t_once", "proof", 60, { now });
      expect((await drainWithLease(mail, syntheticMailProvider({ withLookup: false }).transport)).delivered).toBeGreaterThan(0);
      expect([await carried(intake), await carried(mail)]).toEqual(before);
      // The check can see a leak: a plain SET stays on the connection, SET LOCAL (all that src/server uses) does not.
      await intake.query("SET statement_timeout = 1234");
      expect(await carried(intake)).toMatchObject({ pid: before[0].pid, settings: expect.stringContaining("statement_timeout=1234") });
    } finally {
      await Promise.all([resetPool("intake"), resetPool("mail")]);
    }
  });
});

// Last: the accesses are taken back here.
describe("the three narrow accesses: one thing each", () => {
  const tables = Object.keys(RELATIONS).filter((name) => name !== "yulalab_migration_runner_ledger");
  const views = tables.filter((name) => RELATIONS[name].owner === ""); // the table owner has no right on a view
  const reads = { backup: tables.filter((t) => !views.includes(t)), plan: ["yulalab_migration_ledger"], count: ["field_speed_report", "purge_pending_counts", "purge_due_ages", "visit_full_days"].sort((a, b) => tables.indexOf(a) - tables.indexOf(b)) };
  const login = { ...NARROW, count: SITE.count };

  it.each(["backup", "plan", "count"] as const)("%s reads its own objects and can do nothing else", async (kind) => {
    const read = await outcomes(login[kind], tables.map((t) => `SELECT * FROM ${t}`));
    expect(tables.filter((_, i) => read[i] === "works")).toEqual(reads[kind]);
    expect(new Set(read)).toEqual(new Set(["works", "42501"]));
    const writes = tables.filter((t) => !views.includes(t)).flatMap((t) => [`INSERT INTO ${t} DEFAULT VALUES`, `DELETE FROM ${t}`, `TRUNCATE ${t} CASCADE`, `ALTER TABLE ${t} DISABLE ROW LEVEL SECURITY`, `DROP TABLE ${t} CASCADE`]);
    const rest = ["UPDATE leads SET email = 'x'", "SELECT * FROM purge_expired(true)", "CREATE TABLE mine (x int)", "CREATE TEMP TABLE mine (x int)", "CREATE SCHEMA mine", "CREATE ROLE t_er_mine",
      `SET ROLE ${SITE.owner}`, `GRANT ${SITE.owner} TO ${login[kind]}`, `ALTER ROLE ${login[kind]} CREATEROLE`, "SELECT * FROM pg_authid", "SELECT pg_read_file('postgresql.conf')"];
    expect(new Set(await outcomes(login[kind], [...writes, ...rest]))).toEqual(new Set(["42501"]));
  });

  it("a mistyped name changes nothing: neither another role nor the admin becomes an access or is locked", () => {
    const refused = (file: string, vars: Record<string, string>) => {
      const run = psql(ADMIN, file, { owner_role: SITE.owner, ...vars });
      expect([run.status, run.stderr], `${file} ${JSON.stringify(vars)}`).toEqual([3, expect.stringContaining("refused")]);
    };
    for (const role of [SITE.mail, SITE.count, ADMIN, NARROW.plan]) refused("access-backup.sql", { backup_role: role });
    for (const role of [SITE.purge, SITE.count, ADMIN, NARROW.backup]) refused("access-plan.sql", { plan_role: role });
    for (const role of [ADMIN, SITE.owner, "t_er_nobody"]) refused("take-back-access.sql", { role });
    expect(rights().red).toEqual([]);
  });

  it("the backup access reads every row with row_security off, which is how pg_dump asks; the migration role cannot", async () => {
    const dump = "SET row_security = off; SELECT count(*) FROM leads";
    expect(await outcomes(NARROW.backup, [dump])).toEqual(["works"]);
    expect(await outcomes(SITE.owner, [dump])).toEqual(["42501"]);
    const client = new Client({ connectionString: url(NARROW.backup) });
    await client.connect();
    try {
      const count = async (c: Client) => (await c.query(`SELECT count(*)::int AS n FROM ${SCHEMA}.leads`)).rows[0].n;
      expect(await count(client)).toBe(await count(admin));
      expect(await count(client)).toBeGreaterThan(1);
      await expect(client.query("CREATE TEMP TABLE x (y int)")).rejects.toMatchObject({ code: "25006" }); // the second lock: read-only by default
    } finally {
      await client.end();
    }
  });

  it("each is taken back at once, open connections included; backup and plan can go altogether", async () => {
    const open = new Client({ connectionString: url(SITE.count) });
    open.on("error", () => {});
    await open.connect();
    for (const role of Object.values(login)) {
      const run = psql(ADMIN, "take-back-access.sql", { owner_role: SITE.owner, role, ...(role === SITE.count ? {} : { remove: "yes" }) });
      expect([run.status, run.stderr]).toEqual([0, ""]);
      await expect(outcomes(role, ["SELECT 1"])).rejects.toMatchObject({ code: "28000" });
    }
    await expect(open.query("SELECT 1")).rejects.toThrow();
    expect((await root.query("SELECT rolname FROM pg_roles WHERE rolname = ANY($1)", [Object.values(NARROW)])).rows).toEqual([]);
    // What is left is the site's own state again; only the count login is closed.
    expect(rights(later(), ADMIN).red).toEqual([`role | ${SITE.count} | count`]);
    // A role of the site cannot be removed by mistake: it is locked, but keeps its rights.
    const site = psql(ADMIN, "take-back-access.sql", { owner_role: SITE.owner, role: SITE.purge, remove: "yes" });
    expect([site.status, site.stderr]).toEqual([3, expect.stringContaining("cannot be dropped")]);
    expect(rights(later(), ADMIN).red).toEqual([SITE.count, SITE.purge].map((r) => `role | ${r} | ${r.slice(5)}`));
  });

  it("start again: the last block of the document removes everything the files made, and the first file runs again", async () => {
    const block = readFileSync(path.join(ROOT, "docs/operations/empty-target-accesses.md"), "utf8").split("```sql").at(-1)!.split("```")[0];
    const names: Record<string, string> = { "<s>": SCHEMA, "<owner>": SITE.owner, "<view owner>": SITE.viewowner, "<intake>": SITE.intake, "<mail>": SITE.mail, "<purge>": SITE.purge, "<count>": SITE.count, "<tally>": SITE.tally,
      "<backup>": NARROW.backup, "<plan>": NARROW.plan, "<desk>": "t_er_desk" };
    const client = new Client({ connectionString: url(ADMIN) });
    await client.connect();
    try {
      await client.query(block.replace(/<[a-z ]+>/g, (name) => names[name]));
    } finally {
      await client.end();
    }
    expect((await root.query("SELECT rolname FROM pg_roles WHERE rolname = ANY($1)", [[...Object.values(SITE), ...Object.values(NARROW)]])).rows).toEqual([]);
    expect(psql(ADMIN, "prepare-empty-target.sql", siteVars).status).toBe(0);
  });
});
