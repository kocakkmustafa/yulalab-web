#!/usr/bin/env node
// WEB-183 (YENI-10): the single migration runner. TEST DATABASE ONLY for `apply` and `baseline`.
//
//   node scripts/db/migrate.mjs plan
//   node scripts/db/migrate.mjs apply
//   node scripts/db/migrate.mjs baseline --files <name.sql>[,<name.sql>...] --confirm-applied-by-human
//
// Order source: db/operations/migration-order.json. The ledger table is created by the runner itself from
// db/operations/migration-ledger.sql (it is not a numbered migration). Documentation: docs/operations/migration-runner.md.
//
// Exit codes: 0 clean · 1 stopped (digest mismatch, uncertain file, gap in the order, SQL error) · 2 refused
// (apply/baseline outside the test target or against a non-local address; any mode with an unsupported URL, a malformed
// percent-escape, NODE_PG_FORCE_NATIVE, a remote URL without user and password, or NODE_EXTRA_CA_CERTS/NODE_OPTIONS for a remote target) · 3 usage or configuration error.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { isIPv4 } from "node:net";
import path from "node:path";
import { checkServerIdentity } from "node:tls";
import { fileURLToPath } from "node:url";
import pg from "pg";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");

export const EXIT = Object.freeze({ OK: 0, STOP: 1, REFUSED: 2, USAGE: 3 });
export const LEDGER_TABLE = "yulalab_migration_runner_ledger";
export const SKIP_AFTER_0006 = "skip-after-0006";
export const PLAN_BEGIN = "BEGIN READ ONLY";
export const PLAN_END = "ROLLBACK";
const IDENT = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;
const SETTINGS = [
  ["YULA_MIGRATE_INTAKE_ROLE", "yulalab.intake_role"],
  ["YULA_MIGRATE_MAIL_ROLE", "yulalab.mail_role"],
  ["YULA_MIGRATE_PURGE_ROLE", "yulalab.purge_role"],
  ["YULA_MIGRATE_COUNT_ROLE", "yulalab.count_role"],
  ["YULA_MIGRATE_VIEW_OWNER_ROLE", "yulalab.view_owner_role"],
];

/** A deliberate stop: carries the exit code the CLI returns. */
export class RunnerStop extends Error {
  constructor(message, code = EXIT.STOP) {
    super(message);
    this.code = code;
  }
}

export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** Reads the order file and the bytes of every listed migration. */
export function loadOrder(orderPath, migrationsDir) {
  const parsed = JSON.parse(readFileSync(orderPath, "utf8"));
  if (!Array.isArray(parsed.order)) throw new RunnerStop("order file has no `order` list", EXIT.USAGE);
  const seen = new Set();
  return parsed.order.map((entry) => {
    if (seen.has(entry.file)) throw new RunnerStop(`duplicate entry in order file: ${entry.file}`);
    seen.add(entry.file);
    let sql;
    try {
      sql = readFileSync(path.join(migrationsDir, entry.file), "utf8");
    } catch {
      throw new RunnerStop(`listed in the order file but not readable on disk: ${entry.file}`);
    }
    return { file: entry.file, runner: entry.runner ?? null, sql, sha256: sha256(Buffer.from(sql, "utf8")) };
  });
}

/**
 * Some migrations carry their own top-level `BEGIN;` / `COMMIT;` lines. The runner owns the transaction (the file
 * and its ledger row commit together), so exactly one such pair is removed; any other count stops the run.
 */
export function stripOwnTransaction(sql, file) {
  const begins = sql.match(/^BEGIN;[ \t]*$/gm) ?? [];
  const commits = sql.match(/^COMMIT;[ \t]*$/gm) ?? [];
  if (begins.length === 0 && commits.length === 0) return sql;
  if (begins.length !== 1 || commits.length !== 1) {
    throw new RunnerStop(`${file}: expected exactly one top-level BEGIN;/COMMIT; pair, found ${begins.length}/${commits.length}`);
  }
  const stripped = sql.replace(/^BEGIN;[ \t]*$/m, "").replace(/^COMMIT;[ \t]*$/m, "");
  if (/^(BEGIN|COMMIT|ROLLBACK|START TRANSACTION);/im.test(stripped)) {
    throw new RunnerStop(`${file}: unexpected transaction control after stripping its own BEGIN;/COMMIT;`);
  }
  return stripped;
}

/** Loopback only: `localhost`, `::1`, a real IPv4 in 127.0.0.0/8 (not `127.999.0.1`, `127.1`, `2130706433`), or a unix-socket directory. */
export const isLocalHost = (host) =>
  host === "" || host === "localhost" || host === "::1" || host === "[::1]" || (isIPv4(host) && host.startsWith("127.")) || host.startsWith("/");

// Query keys the runner understands. Anything else (`service`, `dbname`, `ssl`, `options`, `HOST`, `%68ost`, ...) is refused, so
// the connection the driver opens is exactly the one the gate looked at.
const ALLOWED_QUERY_KEYS = new Set(["host", "sslmode", "application_name"]);

/**
 * Parses the database URL into explicit connection fields and checks them. Returns `{ error }` or `{ host, config }`.
 * The driver is later given these fields (never the raw string), so the checked address is the connected address.
 */
export function parseTarget(url) {
  if (!url) return { error: "no database URL (MIGRATION_DATABASE_URL)" };
  let parsed;
  try {
    // `postgres://user@/db?host=/dir` (no host part) is not a WHATWG URL; give it a placeholder host first.
    parsed = new URL(url.replace(/^(postgres(?:ql)?:\/\/[^/?#]*@)(?=[/?#])/i, "$1socket.invalid"));
  } catch {
    return { error: "the database URL is not a valid URL" };
  }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") return { error: "the database URL scheme must be postgres:// or postgresql://" };
  const keys = [...parsed.searchParams.keys()];
  if (keys.some((key) => !ALLOWED_QUERY_KEYS.has(key)) || [...ALLOWED_QUERY_KEYS].some((key) => parsed.searchParams.getAll(key).length > 1)) {
    return { error: "unsupported or repeated database URL parameter (only host, sslmode=disable|require|verify-full, application_name): refused" };
  }
  let authorityHost;
  let user;
  let password;
  let database;
  try {
    authorityHost = parsed.hostname === "socket.invalid" ? "" : decodeURIComponent(parsed.hostname);
    user = decodeURIComponent(parsed.username);
    password = decodeURIComponent(parsed.password);
    database = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
  } catch {
    return { error: "the database URL has a malformed percent-escape" };
  }
  const queryHost = parsed.searchParams.get("host");
  let host;
  if (queryHost !== null) {
    // `?host=` is accepted only as a unix-socket directory with an empty URL host; anything else is a bypass attempt.
    if (authorityHost !== "" || !queryHost.startsWith("/")) return { error: "the database address is ambiguous (`?host=` with a URL host, or a non-socket `?host=`): refused" };
    host = queryHost;
  } else {
    // An empty host would fall back to PGHOST/libpq defaults at connect time: refuse instead of calling it local.
    if (authorityHost === "") return { error: "the database URL has no host (it would fall back to PGHOST): refused" };
    host = authorityHost;
  }
  const sslmode = parsed.searchParams.get("sslmode");
  if (sslmode !== null && !["disable", "require", "verify-full"].includes(sslmode)) return { error: "sslmode must be disable, require or verify-full: refused" };
  if (sslmode === "disable" && !isLocalHost(host)) return { error: "sslmode=disable is accepted for a loopback or socket target only: refused" };
  // WEB-204: a remote target must name a strong sslmode itself. Without one the driver would follow PGSSLMODE (or no TLS at all).
  if (sslmode === null && !isLocalHost(host)) return { error: "a non-local database URL must set sslmode=require or sslmode=verify-full (without it the driver follows PGSSLMODE or connects without TLS): refused" };
  // WEB-233: a remote target must carry its user and password in the URL. Without them `pg` falls back to USER, PGPASSWORD and PGPASSFILE.
  // A loopback or socket target keeps the driver defaults (peer/trust authentication has no password to name).
  if (!isLocalHost(host) && (!user || !password)) return { error: "a non-local database URL must carry both a user name and a password (without them the driver falls back to USER, PGPASSWORD or PGPASSFILE): refused" };
  const config = { host: host.replace(/^\[(.*)\]$/, "$1"), user: user || undefined, password: password || undefined, database: database || undefined };
  if (parsed.port) config.port = Number(parsed.port);
  if (sslmode === "disable") config.ssl = false;
  // `require` and `verify-full` both verify the certificate against the system CAs (as pg-connection-string treats `require` on main).
  if (sslmode === "require" || sslmode === "verify-full") config.ssl = { rejectUnauthorized: true };
  const applicationName = parsed.searchParams.get("application_name");
  if (applicationName) config.application_name = applicationName;
  return { host, config };
}

/** NODE_PG_FORCE_NATIVE would swap in libpq (`pg-native`), which reads `?service=` and multi-host strings the gate does not model. */
const nativeRefusal = (env) =>
  env.NODE_PG_FORCE_NATIVE || process.env.NODE_PG_FORCE_NATIVE ? "NODE_PG_FORCE_NATIVE must be unset: libpq would not connect the way the gate checked" : null;

/**
 * WEB-204: `pg` fills any field the URL leaves out from these variables (PGPORT, PGUSER, PGDATABASE, PGOPTIONS), and the gate does not
 * look at them. The target must come from the URL alone, so their presence is refused (fail closed) rather than silently ignored.
 */
const AMBIENT_PG_VARS = ["PGPORT", "PGUSER", "PGDATABASE", "PGOPTIONS"];
export const ambientRefusal = (env) => {
  const set = AMBIENT_PG_VARS.filter((name) => env[name] || process.env[name]);
  return set.length ? `${set.join("/")} must be unset: a remote target must come from the database URL alone (the driver would fill gaps from the environment; a local target may still take its user and password from the driver defaults)` : null;
};

/**
 * WEB-233: these can widen the CAs Node trusts (an extra CA bundle, the system store, the OpenSSL store or its file/dir, and
 * `NODE_OPTIONS`, which can carry any `--tls-*` flag), which would make the certificate check for a remote target mean less than the
 * documentation says. The two CLI flags that widen it are checked on the runner's own `process.execArgv`. Remote target only (fail closed).
 */
const TRUST_VARS = ["NODE_EXTRA_CA_CERTS", "NODE_OPTIONS", "NODE_USE_SYSTEM_CA", "SSL_CERT_FILE", "SSL_CERT_DIR"];
const TRUST_FLAGS = ["--use-openssl-ca", "--use-system-ca"];
export const trustRefusal = (env, host, execArgv = process.execArgv) => {
  if (isLocalHost(host)) return null;
  const set = [...TRUST_VARS.filter((name) => env[name] || process.env[name]), ...TRUST_FLAGS.filter((flag) => execArgv.includes(flag))];
  return set.length ? `${set.join("/")} must be unset for a non-local target: they can widen the trusted certificate authorities` : null;
};

/** Returns a refusal message, or null when `apply`/`baseline` may touch this database. */
export function writeGuard(env, url) {
  if (env.YULA_MIGRATE_TARGET !== "test") return "YULA_MIGRATE_TARGET must be exactly `test`: the runner writes to a test database only";
  const native = nativeRefusal(env);
  if (native) return native;
  const ambient = ambientRefusal(env);
  if (ambient) return ambient;
  if (env.PGHOSTADDR || env.PGSERVICE || env.PGSERVICEFILE) return "PGHOSTADDR/PGSERVICE/PGSERVICEFILE must be unset: the real host would not be the one in the URL";
  const target = parseTarget(url);
  if (target.error) return target.error;
  if (!isLocalHost(target.host)) {
    return "the database address is not local (loopback, unix socket): the runner writes to a local or CI test database only. Any loopback port or socket directory is accepted, so an ssh tunnel or proxy socket would pass: see docs/operations/migration-runner.md";
  }
  return null;
}

/**
 * Pure classification. `rows` are ledger rows `{ name, sha256, mode }`. Statuses: applied, baseline, pending,
 * skipped (a file that must never run after 0005/0006 and is not recorded). Problems stop the run.
 */
export function classify(order, rows) {
  const byName = new Map(rows.map((row) => [row.name, row]));
  const problems = [];
  const listed = new Set(order.map((entry) => entry.file));
  for (const row of rows) {
    if (!listed.has(row.name)) problems.push({ kind: "belirsiz", file: row.name, detail: "ledger row for a file that is not in the order file" });
  }
  const laterGuardRecorded = order.some((entry) => /^000[56]_/.test(entry.file) && byName.has(entry.file));
  const entries = order.map((entry) => {
    const row = byName.get(entry.file);
    if (row) {
      if (row.sha256 !== entry.sha256) {
        problems.push({ kind: "ozet-uyusmazligi", file: entry.file, detail: `ledger ${row.sha256.slice(0, 12)} != file ${entry.sha256.slice(0, 12)}` });
      }
      return { file: entry.file, status: row.mode, sha256: entry.sha256 };
    }
    if (entry.runner === SKIP_AFTER_0006 && laterGuardRecorded) return { file: entry.file, status: "skipped", sha256: entry.sha256 };
    return { file: entry.file, status: "pending", sha256: entry.sha256 };
  });
  const lastRecorded = entries.map((e) => e.status).reduce((last, status, i) => (status === "applied" || status === "baseline" ? i : last), -1);
  entries.forEach((entry, i) => {
    if (entry.status === "pending" && i < lastRecorded) {
      problems.push({ kind: "bosluk", file: entry.file, detail: "not recorded, but a later file in the order is" });
    }
  });
  return { entries, problems };
}

function configFrom(env) {
  const schema = env.YULA_MIGRATE_SCHEMA || "public";
  if (!IDENT.test(schema)) throw new RunnerStop("YULA_MIGRATE_SCHEMA is not a plain identifier", EXIT.USAGE);
  const settings = [["yulalab.target_schema", schema]];
  for (const [name, key] of SETTINGS) {
    const value = env[name];
    if (!value) continue;
    if (!IDENT.test(value)) throw new RunnerStop(`${name} is not a plain identifier`, EXIT.USAGE);
    settings.push([key, value]);
  }
  return {
    schema,
    settings,
    url: env.MIGRATION_DATABASE_URL || "",
    orderPath: env.YULA_MIGRATE_ORDER_FILE || path.join(ROOT, "db/operations/migration-order.json"),
    migrationsDir: env.YULA_MIGRATE_MIGRATIONS_DIR || path.join(ROOT, "db/migrations"),
    ledgerSqlPath: path.join(ROOT, "db/operations/migration-ledger.sql"),
  };
}

async function setScope(client, cfg) {
  await client.query("SELECT set_config('search_path', quote_ident($1::text), true)", [cfg.schema]);
  for (const [key, value] of cfg.settings) await client.query("SELECT set_config($1::text, $2::text, true)", [key, value]);
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended('yulalab:migrate:' || $1::text, 0))", [cfg.schema]);
}

async function readLedger(client, cfg) {
  const exists = await client.query("SELECT to_regclass($1::text) AS oid", [`"${cfg.schema}".${LEDGER_TABLE}`]);
  if (!exists.rows[0]?.oid) return [];
  const result = await client.query(`SELECT name, sha256, mode FROM "${cfg.schema}".${LEDGER_TABLE} ORDER BY name`);
  return result.rows;
}

const report = (out, entries, problems) => {
  for (const entry of entries) out(`${entry.status.padEnd(8)} ${entry.file} ${entry.sha256.slice(0, 12)}`);
  for (const problem of problems) out(`STOP ${problem.kind}: ${problem.file} (${problem.detail})`);
};

async function runPlan(client, cfg, order, out) {
  await client.query(PLAN_BEGIN);
  try {
    await setScope(client, cfg);
    const rows = await readLedger(client, cfg);
    const { entries, problems } = classify(order, rows);
    out(`plan: ${rows.length === 0 ? "no ledger rows (ledger table absent or empty)" : `${rows.length} ledger rows`}`);
    report(out, entries, problems);
    return problems.length === 0 ? EXIT.OK : EXIT.STOP;
  } finally {
    await client.query(PLAN_END);
  }
}

async function inTransaction(client, work) {
  await client.query("BEGIN");
  try {
    const value = await work();
    await client.query("COMMIT");
    return value;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}

async function runApply(client, cfg, order, out) {
  const ledgerSql = readFileSync(cfg.ledgerSqlPath, "utf8");
  await inTransaction(client, async () => {
    await setScope(client, cfg);
    await client.query(ledgerSql);
  });
  const rows = await inTransaction(client, async () => {
    await setScope(client, cfg);
    return readLedger(client, cfg);
  });
  const { entries, problems } = classify(order, rows);
  if (problems.length > 0) {
    report(out, entries, problems);
    return EXIT.STOP;
  }
  const bySha = new Map(order.map((entry) => [entry.file, entry]));
  let applied = 0;
  for (const entry of entries) {
    if (entry.status === "skipped") out(`skipped  ${entry.file} (${SKIP_AFTER_0006}: never after 0005/0006)`);
    if (entry.status !== "pending") continue;
    const source = bySha.get(entry.file);
    const sql = stripOwnTransaction(source.sql, entry.file);
    try {
      await inTransaction(client, async () => {
        await setScope(client, cfg);
        const again = await readLedger(client, cfg);
        if (again.some((row) => row.name === entry.file)) throw new RunnerStop(`${entry.file} was recorded by another run`);
        await client.query(sql);
        await client.query(`INSERT INTO "${cfg.schema}".${LEDGER_TABLE} (name, sha256, mode) VALUES ($1, $2, 'applied')`, [entry.file, source.sha256]);
      });
    } catch (error) {
      if (error instanceof RunnerStop) throw error;
      throw new RunnerStop(`${entry.file}: ${error.message} (rolled back; nothing of this file is applied)`);
    }
    out(`applied  ${entry.file} ${source.sha256.slice(0, 12)}`);
    applied += 1;
  }
  if (applied === 0) out("nothing to apply");
  return EXIT.OK;
}

async function runBaseline(client, cfg, order, files, out) {
  const ledgerSql = readFileSync(cfg.ledgerSqlPath, "utf8");
  await inTransaction(client, async () => {
    await setScope(client, cfg);
    await client.query(ledgerSql);
    const rows = await readLedger(client, cfg);
    const recorded = new Set(rows.map((row) => row.name));
    for (const file of files) {
      const entry = order.find((candidate) => candidate.file === file);
      if (!entry) throw new RunnerStop(`baseline: ${file} is not in the order file`);
      if (recorded.has(file)) throw new RunnerStop(`baseline: ${file} is already in the ledger`);
      await client.query(`INSERT INTO "${cfg.schema}".${LEDGER_TABLE} (name, sha256, mode) VALUES ($1, $2, 'baseline')`, [file, entry.sha256]);
      out(`baseline ${file} ${entry.sha256.slice(0, 12)}`);
    }
  });
  return EXIT.OK;
}

export function parseArgs(argv) {
  const [mode, ...rest] = argv;
  const flags = { files: [], confirm: false };
  for (let i = 0; i < rest.length; i += 1) {
    if (rest[i] === "--files") {
      flags.files = (rest[i + 1] ?? "").split(",").map((name) => name.trim()).filter(Boolean);
      i += 1;
    } else if (rest[i] === "--confirm-applied-by-human") flags.confirm = true;
    else throw new RunnerStop(`unknown argument: ${rest[i]}`, EXIT.USAGE);
  }
  if (!["plan", "apply", "baseline"].includes(mode ?? "")) throw new RunnerStop("usage: migrate.mjs plan | apply | baseline --files a.sql,b.sql --confirm-applied-by-human", EXIT.USAGE);
  if (mode !== "baseline" && (flags.files.length > 0 || flags.confirm)) throw new RunnerStop("--files and --confirm-applied-by-human belong to `baseline` only", EXIT.USAGE);
  if (mode === "baseline" && (!flags.confirm || flags.files.length === 0)) {
    throw new RunnerStop("baseline needs --files <names> and --confirm-applied-by-human (the proof that they are applied is the human's, not the runner's)", EXIT.USAGE);
  }
  return { mode, ...flags };
}

/**
 * YL-051 b: `pg` sets the TLS server name only for a DNS host. For an IP address (127.0.0.1, ::1, 10.0.0.5) it sets none and Node then
 * checks the certificate against "localhost", so a certificate for `localhost` was accepted on `127.0.0.1` and the IP itself was
 * never checked. The identity check is therefore bound to the host the gate parsed, whatever its kind. A config whose `ssl` is not an
 * object is unchanged (no TLS, or a loopback/socket URL without sslmode where `pg` follows PGSSLMODE: not covered here).
 */
export function withHostCheck(config) {
  if (!config.ssl || typeof config.ssl !== "object") return config;
  const host = config.host;
  return { ...config, ssl: { ...config.ssl, checkServerIdentity: (_servername, cert) => checkServerIdentity(host, cert) } };
}

/** Entry point. `deps.connect(url)` may be injected for tests; it returns a connected pg-like client. */
export async function main(argv, env = process.env, deps = {}) {
  const out = deps.out ?? ((line) => console.log(line));
  try {
    const args = parseArgs(argv);
    const cfg = configFrom(env);
    let refusal;
    if (args.mode !== "plan") refusal = writeGuard(env, cfg.url);
    else {
      // `plan` is read-only and has no address gate (the live read-only plan is YENI-24), but it still connects with explicit fields.
      if (!cfg.url) throw new RunnerStop("no database URL (MIGRATION_DATABASE_URL)", EXIT.USAGE);
      refusal = nativeRefusal(env) ?? ambientRefusal(env) ?? parseTarget(cfg.url).error ?? null;
    }
    const target = parseTarget(cfg.url);
    refusal ??= target.error ?? trustRefusal(env, target.host);
    if (refusal) {
      out(`REFUSED: ${refusal}`);
      return EXIT.REFUSED;
    }
    const order = loadOrder(cfg.orderPath, cfg.migrationsDir);
    const connect = deps.connect ?? (async (_url, config) => {
      const client = new pg.Client({ ...withHostCheck(config), connectionTimeoutMillis: 10000 });
      await client.connect();
      return client;
    });
    const client = await connect(cfg.url, target.config);
    try {
      if (args.mode === "plan") return await runPlan(client, cfg, order, out);
      if (args.mode === "apply") return await runApply(client, cfg, order, out);
      return await runBaseline(client, cfg, order, args.files, out);
    } finally {
      await client.end();
    }
  } catch (error) {
    if (error instanceof RunnerStop) {
      out(`${error.code === EXIT.STOP ? "STOP" : "ERROR"}: ${error.message}`);
      return error.code;
    }
    out(`ERROR: ${error.message}`);
    return EXIT.STOP;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
