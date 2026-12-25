/**
 * YL-092: the database of a trial on the host, which this tool did not start. It is only ever read: every question goes through
 * `reading()`, a transaction the server itself holds to READ ONLY, with a login that has no right to change anything. Nothing
 * here empties, drops or migrates it; an own database for each round is made and taken away by a person.
 *
 * Its address comes from LOAD_TRIAL_DATABASE_URL at the run and from nowhere else. It is never printed and never kept in a
 * report: errors of the driver are given on as their name and code only, and `withoutAddress` goes over every file before it is written.
 */
import { Client } from "pg";
import type { Row } from "./evaluate";
import { readRows } from "./stand";

export const TRIAL_DATABASE = "LOAD_TRIAL_DATABASE_URL";
/** What a person writes on the new database with the admin login: COMMENT ON DATABASE <name> IS '<this>'. The real one is empty too before its first day. */
export const TRIAL_MARK = "yulalab load trial: made-up people only, will be deleted";
/**
 * The schema of a trial, and of nothing else. The Worker asks the database on every connection for its schema and gives up on
 * another one, so a Worker bound to the real database by mistake is stopped before its first form, whatever else is the same.
 */
export const TRIAL_SCHEMA = /^load_trial_[a-z0-9_]{1,40}$/;
const LEDGER = "yulalab_migration_ledger";
/** Tables that the migrations and their runner themselves fill, and with how many rows. */
const FROM_MIGRATIONS: Record<string, number> = { [LEDGER]: Infinity, yulalab_migration_runner_ledger: Infinity, mail_drain_lease: 1 };
/** What the two forms write. */
const OF_THE_FORMS = ["leads", "lead_consents", "event_outbox", "data_requests"];
/** Schemas a database provider brings along. Nobody of ours puts a table there. */
const OF_THE_PROVIDER = [
  "auth", "storage", "realtime", "_realtime", "vault", "extensions", "graphql", "graphql_public", "pgbouncer", "pgsodium", "cron", "net",
  "supabase_functions", "supabase_migrations",
];
const LOCAL = ["localhost", "127.0.0.1", "[::1]"];

/** Its message is ours, holds no value of the address and may be shown. */
export class TrialRefusedError extends Error {
  constructor(reason: string) {
    super(`load trial refused: ${reason}`);
    this.name = "TrialRefusedError";
  }
}

type Reading = Pick<Client, "query">;
export type Leftovers = {
  /** Rows of the two forms that this run did not send, and parts of them without their row (not the site's own alert, which names nobody). */
  strangers: number;
  /** Other tables that hold a row. */
  otherTables: string[];
  /** Mails that left, or that somebody tried to send. */
  mailsTried: number;
};

/** The parts of the address, each checked; the address itself goes no further, so that nothing behind its question mark can weaken the way. */
function partsOf(address: string | undefined) {
  if (!address) throw new TrialRefusedError(`${TRIAL_DATABASE} is not set`);
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    throw new TrialRefusedError(`${TRIAL_DATABASE} is not an address`); // The error of URL repeats it.
  }
  if (!["postgres:", "postgresql:"].includes(url.protocol)) throw new TrialRefusedError(`${TRIAL_DATABASE} is not the address of a PostgreSQL database`);
  const local = LOCAL.includes(url.hostname);
  if (!url.hostname || !url.username || url.pathname.length < 2 || (!local && !url.password)) throw new TrialRefusedError(`${TRIAL_DATABASE} names no server, login, password or database`);
  if (!local && url.password.length < 12) throw new TrialRefusedError(`the password in ${TRIAL_DATABASE} is too short`);
  for (const [name, value] of url.searchParams) {
    if (name !== "sslmode" || !["require", "verify-ca", "verify-full"].includes(value)) throw new TrialRefusedError(`${TRIAL_DATABASE} carries a setting this tool does not take`);
  }
  let parts: string[];
  try {
    parts = [url.username, url.password, url.pathname.slice(1)].map(decodeURIComponent);
  } catch {
    throw new TrialRefusedError(`${TRIAL_DATABASE} is not an address`);
  }
  const [user, password, database] = parts;
  return { host: url.hostname.replace(/^\[|\]$/g, ""), port: Number(url.port || 5432), user, password, database, local };
}

/** Takes the way to the database out of a text, should it ever stand in one. */
export function withoutAddress(text: string, address: string): string {
  const { host, user, password, local } = partsOf(address);
  const { username, password: written } = new URL(address);
  const ways = [address, written, password, ...(local ? [] : [host, username, user])].filter(Boolean);
  const forms = [...new Set(ways.flatMap((one) => [one, JSON.stringify(one).slice(1, -1)]))].sort((a, b) => b.length - a.length);
  return forms.reduce((left, one) => left.replace(new RegExp(one.replace(/[^\w]/g, "\\$&"), "gi"), "[database]"), text);
}

export function openTrialDatabase(address: string | undefined) {
  const { local, ...parts } = partsOf(address);

  /** One moment of the database, which the server holds to reading. A row this login may not see is an error, never "no row". */
  async function reading<T>(ask: (db: Reading) => Promise<T>): Promise<T> {
    const client = new Client({ ...parts, connectionTimeoutMillis: 10_000, query_timeout: 30_000, ssl: local ? false : { rejectUnauthorized: true } });
    client.on("error", () => {}); // A lost connection fails the question, which is reported.
    try {
      await client.connect();
      await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
      await client.query("SET LOCAL row_security = off");
      return await ask(client);
    } finally {
      await client.end().catch(() => {}); // Ends the transaction too: there is nothing to keep.
    }
  }

  /** The mark first: a database without it is asked nothing else. */
  async function schemaOf(db: Reading): Promise<string> {
    const { rows: [marked] } = await db.query<{ mark: string | null }>("SELECT shobj_description(oid, 'pg_database') AS mark FROM pg_catalog.pg_database WHERE datname = current_database()");
    if (marked?.mark !== TRIAL_MARK) throw new TrialRefusedError("the database does not carry the mark of a trial");
    const { rows } = await db.query<{ schema: string }>("SELECT n.nspname AS schema FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE c.relname = $1 AND c.relkind = 'r'", [LEDGER]);
    if (rows.length !== 1) throw new TrialRefusedError(`${rows.length} schemas with our tables, a trial has exactly one`);
    if (!TRIAL_SCHEMA.test(rows[0].schema)) throw new TrialRefusedError("the schema with our tables is not called load_trial_...");
    await db.query(`SET LOCAL search_path = "${rows[0].schema}"`);
    return rows[0].schema;
  }

  async function mayChange(db: Reading, schema: string): Promise<boolean> {
    const { rows: [may] } = await db.query<{ change: boolean }>(`
      SELECT r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR has_schema_privilege(n.oid, 'CREATE') OR has_database_privilege(current_database(), 'CREATE')
             OR EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members m WHERE m.member = r.oid)
             OR EXISTS (SELECT 1 FROM pg_catalog.pg_class c WHERE c.relnamespace = n.oid AND c.relkind IN ('r', 'p')
                         AND (c.relowner = r.oid OR has_any_column_privilege(c.oid, 'INSERT, UPDATE') OR has_table_privilege(c.oid, 'DELETE, TRUNCATE'))) AS change
        FROM pg_catalog.pg_roles r, pg_catalog.pg_namespace n WHERE r.rolname = current_user AND n.nspname = $1`, [schema]);
    return may?.change !== false;
  }

  /** Every table of ours that holds more rows than the migrations put there. */
  async function filled(db: Reading, schema: string): Promise<string[]> {
    const { rows } = await db.query<{ name: string }>("SELECT relname AS name FROM pg_catalog.pg_class WHERE relnamespace = $1::regnamespace AND relkind IN ('r', 'p', 'm', 'f') ORDER BY relname", [schema]);
    if (!OF_THE_FORMS.every((name) => rows.some((row) => row.name === name))) throw new TrialRefusedError("the tables of the forms are not there");
    const full: string[] = [];
    for (const { name } of rows) {
      const { rows: [{ n }] } = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM "${name.replaceAll('"', '""')}"`);
      if (n > (FROM_MIGRATIONS[name] ?? 0)) full.push(name);
    }
    return full;
  }

  return {
    /** Before the first request that writes: throws unless this is an empty database made for a trial. */
    requireEmpty: () => reading(async (db) => {
      const schema = await schemaOf(db);
      if (await mayChange(db, schema)) throw new TrialRefusedError("this login may change the database; the tool takes one that can only read (the backup access)");
      const { rows: elsewhere } = await db.query<{ n: number }>(`
        SELECT count(*)::int AS n FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
         WHERE c.relkind IN ('r', 'p', 'm', 'f') AND n.nspname <> ALL ($1::text[]) AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'`, [[schema, ...OF_THE_PROVIDER]]);
      if (elsewhere[0].n) throw new TrialRefusedError(`${elsewhere[0].n} tables of somebody else are in this database`);
      const full = await filled(db, schema);
      if (full.length) throw new TrialRefusedError(`the database is not empty: ${full.join(", ")}`);
    }),
    /** What is there after requests of `run`. */
    read: (run: string) => reading(async (db): Promise<{ rows: Row[] } & Leftovers> => {
      if (!/^[a-z0-9]{4,16}$/.test(run)) throw new TypeError("run name");
      const schema = await schemaOf(db);
      const ours = `^load-${run}-[0-9]+@example\\.invalid$`;
      const { rows: [counted] } = await db.query<{ strangers: number; tried: number }>(`
        SELECT ((SELECT count(*) FROM leads WHERE email !~ $1) + (SELECT count(*) FROM data_requests WHERE email !~ $1)
              + (SELECT count(*) FROM lead_consents c WHERE NOT EXISTS (SELECT 1 FROM leads l WHERE l.id = c.lead_id))
              + (SELECT count(*) FROM event_outbox e WHERE NOT payload_json ? 'alert' AND NOT EXISTS (SELECT 1 FROM leads l WHERE l.id = e.aggregate_id)
                                                      AND NOT EXISTS (SELECT 1 FROM data_requests d WHERE d.id = e.aggregate_id)))::int AS strangers,
               (SELECT count(*) FROM event_outbox WHERE delivered_at IS NOT NULL OR send_started_at IS NOT NULL OR attempts > 0)::int AS tried`, [ours]);
      return {
        rows: await readRows(db as unknown as Parameters<typeof readRows>[0]),
        strangers: counted.strangers, mailsTried: counted.tried,
        otherTables: (await filled(db, schema)).filter((name) => !OF_THE_FORMS.includes(name)),
      };
    }),
  };
}
export type TrialDatabase = ReturnType<typeof openTrialDatabase>;
