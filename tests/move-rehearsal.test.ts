import { spawnSync } from "node:child_process";
import { appendFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { GET as purgeRoute } from "@/app/api/purge/route";
import { createDataRequest } from "@/server/data-requests";
import { DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV, DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV } from "@/server/data-request-token";
import { getPool, resetPool } from "@/server/db";
import { createLead } from "@/server/leads";
import { drainWithLease } from "@/server/mail";
import { APPROVED_MAIL_IDENTITY, MAIL_IDENTITY_ENV } from "@/server/mail-identity";
import { testDatabaseUrl } from "./helpers/attribution-db";
import { FAKE_TEMPLATE_IDS, installFakeTemplateIds } from "./helpers/fake-template-ids";
import { retryOnDeadlockVictim } from "./helpers/psql-deadlock-retry";
import { syntheticMailProvider } from "./helpers/synthetic-mail-provider";

/**
 * YL-110: the database steps of the move in one go, on ONE database, from empty to the newest migration, each step read back
 * (YL-057 to 060, 069, 070, 074, 075). The admin is no superuser, as at a provider. Made-up rows only.
 * Proven elsewhere and not repeated: all files in one run and the rights table (db-effective-rights), the ways back from 0016 on
 * (the test of each file), every refusal (db-role-matrix), the edges of the count and of the deletion (purge-due-ages, purge-role).
 */
vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });
const ROOT = path.resolve(import.meta.dirname, "..");
const [S, DB, ADMIN, PLAN, BACKUP] = ["t_mv", "t_mv_db", "t_mv_admin", "t_mv_plan", "t_mv_backup"];
const SITE = { owner_role: "t_mv_owner", view_owner_role: "t_mv_viewowner", intake_role: "t_mv_intake", mail_role: "t_mv_mail", purge_role: "t_mv_purge", count_role: "t_mv_count", tally_role: "t_mv_tally" };
const FILES = (JSON.parse(readFileSync(path.join(ROOT, "db/operations/migration-order.json"), "utf8")) as { order: { file: string }[] }).order.map((e) => e.file.slice(0, -4));
const RECORD = readFileSync(path.join(ROOT, "docs/operations/empty-target-state.txt"), "utf8").trim().split("\n").map((line) => line.replace(/^\S+\s+/, ""));
const UNSURE = "0004_studio_qualified_event"; // leaves no trace of its own
const SECRET = "test-only-purge-secret-0123456789abcdef";

let root: Client; // superuser, own database: makes and removes ours
let eye: Client; // superuser inside ours: seeds, and compares what is there
let temp: string;

installFakeTemplateIds();
const url = (user?: string) => {
  const parsed = new URL(testDatabaseUrl(S));
  parsed.pathname = `/${DB}`;
  parsed.searchParams.delete("options");
  if (user) Object.assign(parsed, { username: user, password: "" });
  return parsed.toString();
};
const cleanEnv = (more: Record<string, string> = {}) =>
  ({ ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("PG"))), ...more }) as unknown as NodeJS.ProcessEnv;
const psql = (user: string, file: string, vars: Record<string, string> = {}, more: string[] = [], options = "") => retryOnDeadlockVictim(() => spawnSync("psql",
  [url(user), "--no-psqlrc", "-q", "--set=VERBOSITY=verbose", ...more, ...Object.entries({ schema: S, ...vars }).map(([k, v]) => `--set=${k}=${v}`), "--file", path.resolve(ROOT, "db/operations", file)],
  { encoding: "utf8", cwd: ROOT, env: cleanEnv({ PGOPTIONS: options || "-c client_min_messages=warning" }), timeout: 60_000 }));
const good = (run: ReturnType<typeof psql>) => {
  expect([run.status, run.stderr]).toEqual([0, ""]);
  return run.stdout.trimEnd().split("\n");
};
const one = (file: string) => psql(ADMIN, "apply-one-file.sql", { ...SITE, file });
/** A text of SQL as a file for that command. */
const text = (name: string, sql: string) => {
  writeFileSync(path.join(temp, name), sql);
  return path.join(temp, name);
};
const migration = (file: string) => `../migrations/${file}.sql`;
const plan = () => good(psql(ADMIN, "access-plan.sql", { owner_role: SITE.owner_role, plan_role: PLAN }));

/** What read-live-state.sql says to the plan access, by its three words. */
function state(): Record<string, string[]> {
  const lines = good(psql(PLAN, "read-live-state.sql", {}, ["--csv"], `-c search_path=${S}`)).join("\n");
  const told: Record<string, string[]> = { "uygulanmış": [], "uygulanmamış": [], belirsiz: [] };
  for (const [, file, word] of lines.matchAll(/^\d+,(\d{4}_\w+)\.sql,([^,]+),/gm)) told[word].push(file);
  return told;
}
/** Everything that makes the schema, with rights and memberships; tables without their order of columns. */
const catalog = async () => (await eye.query<{ line: string }>(`
  SELECT concat_ws('|', 'column', c.relname, a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull, pg_get_expr(d.adbin, d.adrelid),
      (SELECT string_agg(x::text, ',' ORDER BY x::text) FROM unnest(a.attacl) x)) AS line
    FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
   WHERE c.relnamespace = '${S}'::regnamespace AND a.attnum > 0 AND NOT a.attisdropped
  UNION ALL SELECT concat_ws('|', 'relation', relname, relkind, relowner::regrole, relrowsecurity, relforcerowsecurity, reloptions,
      (SELECT string_agg(x::text, ',' ORDER BY x::text) FROM unnest(relacl) x), CASE WHEN relkind = 'v' THEN pg_get_viewdef(oid) END, obj_description(oid, 'pg_class')) FROM pg_class WHERE relnamespace = '${S}'::regnamespace
  UNION ALL SELECT concat_ws('|', 'constraint', conrelid::regclass, conname, pg_get_constraintdef(oid), obj_description(oid, 'pg_constraint')) FROM pg_constraint WHERE connamespace = '${S}'::regnamespace
  UNION ALL SELECT concat_ws('|', 'rule', tablename, policyname, permissive, roles, cmd, qual, with_check) FROM pg_policies WHERE schemaname = '${S}'
  UNION ALL SELECT concat_ws('|', 'trigger', pg_get_triggerdef(t.oid), t.tgenabled) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE c.relnamespace = '${S}'::regnamespace AND NOT t.tgisinternal
  UNION ALL SELECT concat_ws('|', 'function', pg_get_functiondef(oid), proowner::regrole, proacl, obj_description(oid, 'pg_proc')) FROM pg_proc WHERE pronamespace = '${S}'::regnamespace
  UNION ALL SELECT concat_ws('|', 'schema', (SELECT string_agg(x::text, ',' ORDER BY x::text) FROM unnest(nspacl) x)) FROM pg_namespace WHERE nspname = '${S}'
  UNION ALL SELECT concat_ws('|', 'member', roleid::regrole, member::regrole, admin_option, inherit_option, set_option, grantor::regrole) FROM pg_auth_members WHERE roleid::regrole::text LIKE 't_mv_%'
  ORDER BY 1`)).rows.map((row) => row.line);
const sum = async (sql: string) => (await eye.query(sql)).rows[0];
const drop = async () => {
  await root.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
  for (const role of [...Object.values(SITE), PLAN, BACKUP, ADMIN]) await root.query(`DROP ROLE IF EXISTS ${role}`);
};

beforeAll(async () => {
  expect(["localhost", "127.0.0.1", "[::1]"]).toContain(new URL(testDatabaseUrl(S)).hostname); // drops a database by name
  temp = mkdtempSync(path.join(os.tmpdir(), "move-"));
  root = new Client({ connectionString: testDatabaseUrl("public") });
  await root.connect();
  await drop();
  await root.query(`CREATE ROLE ${ADMIN} LOGIN NOSUPERUSER CREATEROLE BYPASSRLS`);
  await root.query(`CREATE DATABASE ${DB} OWNER ${ADMIN}`);
  eye = new Client({ connectionString: url() });
  await eye.connect();
  await eye.query(`SET search_path = ${S}`);
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await eye?.end();
  await drop();
  await root.end();
  rmSync(temp, { recursive: true, force: true });
});

/** The way back of each file before 0016 and of 0027, as its header says it (0005 has none there). After it, the file applies again. */
const again = (...files: string[]) => files.map((file) => `\\ir '${path.join(ROOT, "db/migrations", `${file}.sql`)}'\n`).join("");
const WAY_BACK: Record<string, string> = {
  "0005_studio_acceptance_metric": `DROP TRIGGER event_outbox_bind_studio_qualified ON event_outbox; DROP FUNCTION enforce_studio_qualified_route();
    DROP INDEX event_outbox_studio_qualified_once, data_requests_recipient_cooldown_idx, data_requests_global_window_idx;\n${again("0004_studio_qualified_event")}`,
  "0006_funnel_events_locales": `ALTER TABLE attributions DROP CONSTRAINT attributions_locale_check;
    ALTER TABLE attributions ADD CONSTRAINT attributions_locale_check CHECK (locale IN ('tr', 'en'));\n${again("0005_studio_acceptance_metric")}`,
  "0007_purge_expired_function": "DROP FUNCTION purge_expired(boolean, timestamptz);",
  "0008_purge_count_view": `DROP VIEW purge_pending_counts;
    ${["attributions", "leads", "event_outbox", "data_requests"].map((t) => `DROP POLICY yulalab_count_view_read ON ${t};`).join(" ")}
    REVOKE SELECT ON attributions, leads, event_outbox, data_requests FROM ${SITE.view_owner_role};
    REVOKE USAGE ON SCHEMA ${S} FROM ${SITE.count_role}, ${SITE.view_owner_role};`,
  "0009_request_gate": "DROP TABLE request_gate_buckets, request_gate_salts;",
  "0010_purge_request_gate": `DROP POLICY yulalab_count_view_read ON request_gate_buckets; DROP POLICY yulalab_count_view_read ON request_gate_salts;
    REVOKE SELECT ON request_gate_buckets, request_gate_salts FROM ${SITE.view_owner_role};
    DROP VIEW purge_pending_counts, purge_due_schedule;\n${again("0008_purge_count_view", "0007_purge_expired_function")}`,
  "0011_data_request_product": "ALTER TABLE data_requests DROP COLUMN product;",
  "0012_data_request_lifecycle": `${again("0010_purge_request_gate")}DROP INDEX event_outbox_staff_notice_once;
    ALTER TABLE event_outbox DROP CONSTRAINT event_outbox_event_type_check, ADD CONSTRAINT event_outbox_event_type_check
      CHECK (event_type IN ('lead_receipt','lead_internal_route','data_request_verification'));
    ALTER TABLE data_requests DROP COLUMN assigned_to;`,
  "0013_open_request_ceiling": again("0012_data_request_lifecycle"),
  "0014_mail_drain_lease": "DROP TABLE mail_drain_lease;",
  "0015_mail_send_marker": "ALTER TABLE event_outbox DROP COLUMN send_started_at;",
  "0027_tally_login": `DROP TRIGGER attributions_take_place ON attributions; DROP FUNCTION take_visit_place();
    DROP VIEW visit_full_days; DROP TABLE visit_day_places;
    DROP POLICY yulalab_tally_insert ON attributions; DROP POLICY yulalab_tally_select ON field_speed_counts;
    DROP POLICY yulalab_tally_insert ON field_speed_counts; DROP POLICY yulalab_tally_update ON field_speed_counts;
    REVOKE ALL ON attributions, field_speed_counts FROM ${SITE.tally_role}; REVOKE USAGE ON SCHEMA ${S} FROM ${SITE.tally_role};
    GRANT INSERT (event_version, session_id_hash, event_name, product_slug, locale, source, medium, campaign, content, page_path, target_url,
                  target_category, created_at, purge_at) ON attributions TO ${SITE.intake_role};
    GRANT SELECT, INSERT, UPDATE (hits) ON field_speed_counts TO ${SITE.intake_role};`,
};

/** The two rows 0005 rewrites. Only the earlier text of 0004 took the word of the first one: its list is imitated here. */
const OLD_ROWS = `ALTER TABLE attributions DROP CONSTRAINT attributions_event_name_check, ADD CONSTRAINT attributions_event_name_check CHECK (event_name LIKE 'studio_application_%');
  INSERT INTO attributions (event_version, session_id_hash, event_name, locale, page_path) VALUES (1, repeat('a', 64), 'studio_application_qualified', 'tr', '/studio');
  INSERT INTO event_outbox (event_type, aggregate_id, payload_json) VALUES ('lead_internal_route', gen_random_uuid(), '{"route": "studio-qualified"}'), ('lead_internal_route', gen_random_uuid(), '{"route": "studio"}')`;

describe("the move on one database, step by step", () => {
  it("a run that breaks in the middle: the files before it stay, its own leaves nothing, and \"start again\" of the document works", async () => {
    cpSync(path.join(ROOT, "db"), path.join(temp, "db"), { recursive: true });
    const broken = path.join(temp, "db/migrations/0013_open_request_ceiling.sql");
    appendFileSync(broken, "\nSELECT 1/0;\n");
    good(psql(ADMIN, "prepare-empty-target.sql", SITE));
    const run = psql(ADMIN, path.join(temp, "db/operations/apply-empty-target.sql"), SITE);
    expect([run.status, run.stderr]).toEqual([3, expect.stringContaining("division by zero")]);
    expect(run.stdout.trimEnd().split("\n").at(-1)).toMatch(/^0012_data_request_lifecycle /);
    const refused = psql(ADMIN, "apply-empty-target.sql", SITE);
    expect([refused.status, refused.stderr]).toEqual([3, expect.stringContaining("not empty")]);
    const block = readFileSync(path.join(ROOT, "docs/operations/empty-target-accesses.md"), "utf8").split("```sql").at(-1)!.split("```")[0];
    const names: Record<string, string> = { "<s>": S, "<owner>": SITE.owner_role, "<view owner>": SITE.view_owner_role, "<intake>": SITE.intake_role, "<mail>": SITE.mail_role,
      "<purge>": SITE.purge_role, "<count>": SITE.count_role, "<tally>": SITE.tally_role, "<backup>": BACKUP, "<plan>": PLAN, "<desk>": "t_mv_desk" };
    const client = new Client({ connectionString: url(ADMIN) });
    await client.connect();
    await client.query(block.replace(/<[a-z ]+>/g, (name) => names[name])).finally(() => client.end());
    expect(await sum(`SELECT to_regnamespace('${S}') AS schema, (SELECT count(*)::int FROM pg_roles WHERE rolname LIKE 't_mv_%' AND rolname <> '${ADMIN}') AS roles`)).toEqual({ schema: null, roles: 0 });
  });

  it("YL-057: the read-only plan on the empty target: nothing is applied, and reading changes nothing", async () => {
    good(psql(ADMIN, "prepare-empty-target.sql", SITE));
    plan();
    const before = await catalog();
    expect(state()).toEqual({ "uygulanmış": [], "uygulanmamış": FILES, belirsiz: [] });
    expect(await catalog()).toEqual(before);
  });

  it("YL-058 to 060: one file after the other, each with its recorded line, its row in the plan and its way back", async () => {
    // The row that says which way was taken: apply-empty-target.sql writes it with 0004, a single file does not.
    const ledger = /^INSERT INTO yulalab_migration_ledger[^;]*;/m.exec(readFileSync(path.join(ROOT, "db/operations/apply-empty-target.sql"), "utf8"))![0];
    for (const [i, file] of FILES.entries()) {
      if (file.startsWith("0005")) good(psql(ADMIN, "access-backup.sql", { owner_role: SITE.owner_role, backup_role: BACKUP })); // it counts before 0005
      const before = await catalog();
      if (file.startsWith("0005")) {
        const count = (user: string) => psql(user, "read-0005-count.sql", {}, ["--csv", "--tuples-only"], `-c search_path=${S}`);
        expect(good(count(BACKUP))).toEqual(["0,0"]);
        await eye.query(OLD_ROWS);
        expect(good(count(BACKUP))).toEqual(["1,1"]); // exactly the two rows the file is going to change
        expect(count(PLAN)).toMatchObject({ status: 3, stdout: "" }); // no right: an error, never a zero
      }
      const gone = Number((await sum(`SELECT count(*) AS n FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid WHERE c.relnamespace = '${S}'::regnamespace AND c.relkind = 'r' AND a.attisdropped`)).n);
      const lines = good(one(file === "0004_access_boundary" ? text("0004.sql", `${again(file)}${ledger}`) : migration(file)))
        .map((line) => line.replace(/^\S+\s+/, "").replace(/columns (\d+)/, (_, n) => `columns ${Number(n) - gone}`)); // a dropped column is still counted
      expect(lines, file).toEqual([RECORD[i], RECORD[i + 1], "now read-live-state.sql and read-effective-rights.sql"]);
      if (file === "0004_access_boundary") plan(); // the ledger is new: only now may the plan access read it
      const here = FILES.slice(0, i + 1).filter((name) => name !== UNSURE);
      expect(state(), file).toEqual({ "uygulanmış": here, "uygulanmamış": FILES.slice(i + 1).filter((name) => name !== UNSURE), belirsiz: [UNSURE] });
      const after = await catalog();
      if (file !== UNSURE) expect(after, file).not.toEqual(before);
      expect(after.filter((line) => line.startsWith("member")), file).toEqual(before.filter((line) => line.startsWith("member")));

      if (file.startsWith("0005")) {
        expect((await eye.query("SELECT event_name AS word FROM attributions UNION ALL SELECT payload_json->>'route' FROM event_outbox")).rows.map((row) => row.word)).toEqual(["studio_application_submitted", "studio", "studio"]);
        await eye.query("DELETE FROM attributions; DELETE FROM event_outbox");
      }
      if (WAY_BACK[file] === undefined) continue;
      good(one(text("way-back.sql", WAY_BACK[file])));
      expect(await catalog(), `${file}: way back`).toEqual(before);
      good(one(migration(file)));
      expect(await catalog(), `${file}: again`).toEqual(after);
    }
  });

  it("a single file that breaks at its last statement, or loses its connection, leaves nothing: no object, right or membership", async () => {
    const before = await catalog();
    const ways = { "0019_display_locale": "-- way back\nALTER TABLE leads DROP COLUMN display_locale;", "0026_purge_due_ages": "DROP VIEW purge_due_ages;" };
    for (const [file, first] of Object.entries(ways)) {
      for (const [end, said] of [["SELECT 1/0;", "division by zero"], ["SET LOCAL transaction_timeout = '50ms'; SELECT pg_sleep(5);", "terminating connection"]]) {
        const run = one(text("broken.sql", `${first}\n${file.startsWith("0026") ? again(file) : "CREATE TABLE left_over (x int);"}\n${end}\n`));
        expect([run.status, run.stderr]).toEqual([expect.toBeOneOf([2, 3]), expect.stringContaining(said)]);
        expect(await catalog(), `${file}: ${said}`).toEqual(before);
      }
    }
  });

  it("the end is the recorded state: the rights table is green, with the server's own logins named", () => {
    const vars = { ...SITE, plan_role: PLAN, backup_role: BACKUP, admin_role: ADMIN };
    plan();
    good(psql(ADMIN, "access-backup.sql", { owner_role: SITE.owner_role, backup_role: BACKUP })); // again: tables came after it
    const rights = (known?: string) => psql(PLAN, "read-effective-rights.sql", { ...vars, ...(known ? { known } : {}) }, ["--no-align", "--field-separator=\u001f", "--record-separator=\u001e", "--pset=footer=off"]);
    const cells = (out: string) => out.split("\u001e").map((row) => row.trimStart().split("\u001f"));
    const others = cells(rights().stdout).filter((c) => c[1] === "other role with power" && !c[2].startsWith("t_mv_")).map((c) => c[5]).join(";");
    const end = rights(others);
    expect([end.status, cells(end.stdout).filter((c) => c[0] === "RED")]).toEqual([0, []]);
  });
});

describe("the accesses, the mails, the count and the deletion on that database", () => {
  const DELETE = [["attributions"], ["leads"], ["lead_consents"], ["event_outbox"], ["data_requests"]].map(([t]) => `DELETE FROM ${t}`);
  const COUNT = ["SELECT * FROM purge_pending_counts", "SELECT * FROM purge_due_ages", "SELECT * FROM purge_due_schedule", "SELECT * FROM visit_full_days", "SELECT * FROM purge_expired(true)", "SELECT * FROM purge_expired(false)", "SELECT * FROM visit_totals(30)"];
  const purge = async () => {
    const response = await purgeRoute(new Request("http://localhost/api/purge", { headers: { authorization: `Bearer ${SECRET}` } }));
    return { status: response.status, body: await response.json() };
  };
  /** The count as the founder runs it, by its own script. */
  const report = () => {
    const run = spawnSync("node_modules/.bin/tsx", ["scripts/ops/purge-count-report.ts"], { cwd: ROOT, encoding: "utf8", env: cleanEnv({ YULA_COUNT_DATABASE_URL: url(SITE.count_role), YULA_DATABASE_SCHEMA: S }) });
    expect([run.status, run.stderr]).toEqual([0, ""]);
    return { ...Object.fromEntries([...run.stdout.matchAll(/^([a-z_]+) +(\d+) /gm)].map((m) => [m[1], Number(m[2])]).filter(([, n]) => n !== 0)), last: /A deletion now would take (\d+) rows/.exec(run.stdout)?.[1] };
  };
  const rows = () => sum(`SELECT (SELECT count(*)::int FROM leads) AS leads, (SELECT count(*)::int FROM lead_consents) AS consents, (SELECT count(*)::int FROM data_requests) AS requests,
    (SELECT count(*)::int FROM event_outbox) AS mails, (SELECT count(*)::int FROM attributions) AS visits`);

  beforeAll(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.stubEnv("YULA_DATABASE_SCHEMA", S);
    vi.stubEnv("YULA_INTAKE_DATABASE_URL", url(SITE.intake_role));
    vi.stubEnv("YULA_MAIL_DATABASE_URL", url(SITE.mail_role));
    vi.stubEnv("YULA_PURGE_DATABASE_URL", "");
    vi.stubEnv("CRON_SECRET", SECRET);
    for (const key of ["fromEmail", "fromName", "replyToEmail", "internalAddress"] as const) vi.stubEnv(MAIL_IDENTITY_ENV[key], APPROVED_MAIL_IDENTITY[key]);
    for (const [key, value] of Object.entries(FAKE_TEMPLATE_IDS)) vi.stubEnv(key, value);
    vi.stubEnv(DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV, "k1");
    vi.stubEnv(DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV, "test-only-current-data-request-secret-32-bytes");
  });
  afterAll(() => Promise.all([resetPool("intake"), resetPool("mail"), resetPool("purge")]));

  it("YL-069: with the two accesses of the web service nobody can delete or count, even with the switch and the secret", async () => {
    for (const login of [SITE.intake_role, SITE.mail_role]) {
      const client = new Client({ connectionString: url(login) });
      await client.connect();
      try {
        await client.query(`SET search_path = ${S}`);
        for (const sql of [...DELETE.map((d) => `${d} WHERE false`), ...COUNT]) {
          if (login === SITE.mail_role && sql.startsWith("DELETE FROM event_outbox")) continue; // the queue is the work of this one
          expect(await client.query(sql).then(() => "works", (e: { code?: string }) => e.code), `${login}: ${sql}`).toBe("42501");
        }
      } finally {
        await client.end();
      }
    }
    expect(await purge()).toEqual({ status: 503, body: { purged: null, reason: "purge_disabled" } });
    vi.stubEnv("YULA_PURGE_ENABLED", "1");
    expect(await purge()).toEqual({ status: 503, body: { purged: null, reason: "storage_unavailable" } });
    vi.stubEnv("YULA_PURGE_ENABLED", "0");
  });

  it("YL-074 and 075 with nothing there: the count says zero for every table, and a deletion deletes nothing", async () => {
    expect(report()).toEqual({ last: "0" });
    vi.stubEnv("YULA_PURGE_DATABASE_URL", url(SITE.purge_role));
    expect((await purge()).body.reason).toBe("purge_disabled"); // the access alone opens nothing
    vi.stubEnv("YULA_PURGE_ENABLED", "1");
    const { status, body } = await purge();
    expect([status, body]).toEqual([200, expect.objectContaining({ purged: 0, purgedLeads: 0, purgedOutbox: 0, expiredVerifications: 0, purgedDataRequests: 0, mailCounts: 0, speedCounts: 0, requestProofs: 0 })]);
    vi.stubEnv("YULA_PURGE_ENABLED", "0");
    expect(await rows()).toEqual({ leads: 0, consents: 0, requests: 0, mails: 0, visits: 0 });
  });

  it("YL-070: an empty queue sends nothing; one request is one mail; a repeat sends none; a lost answer waits and is not sent twice", async () => {
    const provider = syntheticMailProvider({ withLookup: false });
    const drain = async () => {
      const { delivered, failed, uncertain, remaining } = await drainWithLease(await getPool("mail"), provider.transport);
      return { delivered, failed, uncertain, remaining };
    };
    const nothing = { delivered: 0, failed: 0, uncertain: 0, remaining: 0 };
    expect(await drain()).toEqual(nothing);
    await createDataRequest(await getPool("intake"), { email: "ada@example.test", requestType: "delete" }, { now: new Date() });
    expect(await drain()).toEqual({ ...nothing, delivered: 1 });
    expect(await drain()).toEqual(nothing);
    expect(provider.attempts.length).toBe(1);
    await createLead(await getPool("intake"), { name: "Eve", email: "eve@example.test", intent: "studio", message: "hello", locale: "en" }, { now: new Date() });
    provider.state.loseNextResponse = true;
    expect(await drain()).toMatchObject({ uncertain: 1 });
    const sent = provider.attempts.length;
    await drain();
    expect(new Set(provider.attempts.map((mail) => mail.outboxId)).size).toBe(provider.attempts.length);
    expect(provider.attempts.length).toBeGreaterThanOrEqual(sent);
  });

  it("YL-074 and 075 with made-up old rows: the count names them, the deletion takes exactly these, and the count is zero again", async () => {
    const fresh = await rows();
    await eye.query(`INSERT INTO leads (name, email, intent, message, locale, dedupe_key) VALUES ('Old', 'old@example.test', 'studio', 'old', 'tr', repeat('b', 64));
      INSERT INTO lead_consents (lead_id, notice_version, lawful_basis) SELECT id, '2026-01-01', 'consent' FROM leads WHERE name = 'Old';
      UPDATE leads SET created_at = created_at - interval '900 days', retention_until = now() - interval '1 second' WHERE name = 'Old';
      INSERT INTO attributions (event_version, session_id_hash, event_name, locale, page_path, created_at, purge_at) VALUES (1, repeat('c', 64), 'product_view', 'de', '/', now() - interval '31 days', now() - interval '1 day'), (1, repeat('d', 64), 'product_view', 'de', '/', now(), now() + interval '30 days');
      INSERT INTO data_requests (id, email, request_type, verification_state, purge_at, created_at) VALUES (gen_random_uuid(), 'gone@example.test', 'delete', 'expired', now() - interval '1 day', now() - interval '31 days')`);
    expect(report()).toEqual({ attributions: 1, leads: 1, data_requests_deleted: 1, last: "3" });
    expect((await purge()).status).toBe(503);
    expect(report()).toMatchObject({ last: "3" }); // closed: nothing was taken
    vi.stubEnv("YULA_PURGE_ENABLED", "1");
    expect(await purge()).toMatchObject({ status: 200, body: { purged: 1, purgedLeads: 1, purgedDataRequests: 1 } });
    vi.stubEnv("YULA_PURGE_ENABLED", "0");
    expect(report()).toEqual({ last: "0" });
    expect(await rows()).toEqual({ ...fresh, visits: fresh.visits + 1 });
  });
});
