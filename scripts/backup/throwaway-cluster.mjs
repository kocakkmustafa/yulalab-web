/**
 * YL-055: a throwaway PostgreSQL server for proofs with real tools: own directory, own port on 127.0.0.1, made-up data
 * only, gone after stop(). Several can run side by side (a source and a separate restore target).
 * Uses the PostgreSQL programs on PATH, or those of YULA_PROOF_PG_BIN. No existing server is ever touched.
 */
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import net from "node:net";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "../..");
export const ADMIN = "proof_admin";
export const ROLES = { owner_role: "proof_owner", view_owner_role: "proof_viewowner", intake_role: "proof_intake", mail_role: "proof_mail", purge_role: "proof_purge", count_role: "proof_count", tally_role: "proof_tally", desk_role: "proof_desk" };
export const BACKUP_ROLE = "proof_backup";

/** The environment of every program started here: nothing that could lead libpq to another server. */
export function cleanEnv(extra = {}) {
  const bin = process.env.YULA_PROOF_PG_BIN;
  return { PATH: bin ? `${bin}:${process.env.PATH}` : process.env.PATH, HOME: process.env.HOME, LC_ALL: "C", ...extra };
}

export function must(command, args, options = {}) {
  const run = spawnSync(command, args, { encoding: "utf8", env: cleanEnv(), maxBuffer: 1 << 28, ...options });
  if (run.error || run.status !== 0) throw new Error(`${command} failed (${run.error?.code ?? run.status}): ${(run.stderr ?? "").slice(-2000)}`);
  return run.stdout;
}

const freePort = () => new Promise((resolve, reject) => {
  const probe = net.createServer().on("error", reject).listen(0, "127.0.0.1", () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  });
});

/** A certificate for `localhost` that only its own file vouches for. */
export function makeCertificate(dir, name) {
  const [key, cert] = [path.join(dir, `${name}.key`), path.join(dir, `${name}.crt`)];
  must("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost", "-keyout", key, "-out", cert]);
  return { key, cert };
}

export async function startCluster(dir) {
  mkdirSync(dir, { mode: 0o700 });
  const [data, port] = [path.join(dir, "data"), await freePort()];
  must("initdb", ["-D", data, "-U", ADMIN, "-A", "trust", "-E", "UTF8", "--locale=C", "--no-sync"]);
  const tls = makeCertificate(dir, "server");
  appendFileSync(path.join(data, "postgresql.conf"), `\nport = ${port}\nlisten_addresses = '127.0.0.1'\nunix_socket_directories = ''\nfsync = off\nssl = on\nssl_cert_file = '${tls.cert}'\nssl_key_file = '${tls.key}'\n`);
  must("pg_ctl", ["-D", data, "-l", path.join(dir, "server.log"), "-w", "-t", "120", "start"], { stdio: "ignore" });

  const url = (db, user = ADMIN) => `postgres://${user}@localhost:${port}/${db}`;
  const psql = (db, args, options) => must("psql", [url(db), "--no-psqlrc", "-X", "-q", "-A", "-t", "--set=ON_ERROR_STOP=1", ...args], options);
  const sql = (db, text) => psql(db, ["-f", "-"], { input: text }).trim();
  return {
    port, tls, url, sql,
    version: must("psql", ["--version"]).trim(),
    /** An empty database with the site's roles, schema and every migration, the desk access and the narrow backup access (YL-052). */
    site(db, schema) {
      sql("postgres", `CREATE DATABASE ${db}`);
      const vars = Object.entries({ schema, ...ROLES }).map(([k, v]) => `--set=${k}=${v}`);
      const file = (name, more = []) => psql(db, [...vars, ...more, "--file", path.join(ROOT, "db/operations", name)], { cwd: ROOT, env: cleanEnv({ PGOPTIONS: "-c client_min_messages=warning" }) });
      file("prepare-empty-target.sql");
      file("apply-empty-target.sql");
      file("access-desk.sql");
      file("access-backup.sql", [`--set=backup_role=${BACKUP_ROLE}`]);
    },
    /** One line per table of the schema: name, rows, and a hash over every value. */
    contents(db, schema) {
      const tables = sql(db, `SELECT quote_ident(tablename) FROM pg_tables WHERE schemaname = '${schema}' ORDER BY 1`).split("\n").filter(Boolean);
      return tables.map((t) => sql(db, `SELECT '${t}', count(*), md5(coalesce(string_agg(md5(x::text), '' ORDER BY md5(x::text)), '')) FROM ${schema}.${t} x`));
    },
    /** What makes the schema: columns, constraints, indexes, row rules, triggers, functions, views. Brackets and spaces are
     *  left out, PostgreSQL writes some of them differently after a restore. */
    definitions(db, schema) {
      const inSchema = (column) => `${column} = '${schema}'::regnamespace`;
      return sql(db, `SELECT regexp_replace(line, '[()[:space:]]', '', 'g') FROM (
        SELECT concat_ws('|', 'column', c.relname, a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull, pg_get_expr(d.adbin, d.adrelid)) line
          FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
         WHERE ${inSchema("c.relnamespace")} AND a.attnum > 0 AND NOT a.attisdropped
        UNION ALL SELECT concat_ws('|', 'table', relname, relkind, relrowsecurity, relforcerowsecurity) FROM pg_class WHERE ${inSchema("relnamespace")}
        UNION ALL SELECT concat_ws('|', 'constraint', conrelid::regclass, conname, pg_get_constraintdef(oid)) FROM pg_constraint WHERE ${inSchema("connamespace")}
        UNION ALL SELECT concat_ws('|', 'index', indexdef) FROM pg_indexes WHERE schemaname = '${schema}'
        UNION ALL SELECT concat_ws('|', 'rule', tablename, policyname, permissive, roles, cmd, qual, with_check) FROM pg_policies WHERE schemaname = '${schema}'
        UNION ALL SELECT concat_ws('|', 'trigger', pg_get_triggerdef(t.oid), t.tgenabled) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE ${inSchema("c.relnamespace")} AND NOT t.tgisinternal
        UNION ALL SELECT concat_ws('|', 'function', pg_get_functiondef(oid)) FROM pg_proc WHERE ${inSchema("pronamespace")}
        UNION ALL SELECT concat_ws('|', 'view', viewname, definition) FROM pg_views WHERE schemaname = '${schema}') x ORDER BY 1`);
    },
    stop() {
      spawnSync("pg_ctl", ["-D", data, "-m", "immediate", "-w", "stop"], { env: cleanEnv(), stdio: "ignore" });
    },
  };
}
