import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { Pool } from "pg";
import { requireTestDatabaseUrl, testDatabaseUrl } from "./attribution-db";
import { tolerateServerTermination } from "./pool-termination";

const ROOT = path.resolve(import.meta.dirname, "../..");
const NAMES = ["owner", "viewowner", "intake", "mail", "purge", "count", "tally"] as const;
export type RoleDatabase = {
  role: Record<(typeof NAMES)[number], string>;
  /** Superuser and one login per role (the view owner has none), search_path set to the schema. */
  admin: Pool;
  owner: Pool;
  intake: Pool;
  mail: Pool;
  purge: Pool;
  count: Pool;
  tally: Pool;
  /** One migration file as the table owner, in one transaction with the settings of the runner. */
  apply: (sql: string) => Promise<void>;
  close: () => Promise<void>;
};
export const migrationText = (file: string) => readFileSync(path.join(ROOT, "db/migrations", file), "utf8");

/** A database of its own with the seven real roles, filled by the repository's runner: every migration, or those up to `last`. */
export async function openRoleDatabase(prefix: string, last?: string): Promise<RoleDatabase> {
  const db = `${prefix}_db`;
  const role = Object.fromEntries(NAMES.map((name) => [name, `${prefix}_${name}`])) as RoleDatabase["role"];
  if (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(testDatabaseUrl(prefix)).hostname)) throw new Error("a local test server only");
  // pg lets a host named in the query win over the one just checked.
  if (new URL(requireTestDatabaseUrl()).search) throw new Error("the address of the test server without settings behind a question mark");
  let closing = false;
  const open = (connectionString: string, max: number) => tolerateServerTermination(new Pool({ connectionString, max }), () => closing);
  const url = (user?: string) => {
    const parsed = new URL(testDatabaseUrl(prefix));
    parsed.pathname = `/${db}`;
    if (user) Object.assign(parsed, { username: user, password: "" });
    return parsed;
  };
  const root = open(testDatabaseUrl("public"), 1);
  const drop = async () => {
    await root.query(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
    await root.query(`DROP ROLE IF EXISTS ${Object.values(role).join(", ")}`);
  };
  await drop();
  await root.query(`CREATE DATABASE ${db}`);
  await root.query(`REVOKE TEMPORARY ON DATABASE ${db} FROM PUBLIC`);
  for (const name of NAMES) {
    await root.query(`CREATE ROLE ${role[name]} ${name === "viewowner" ? "NOLOGIN" : "LOGIN"} NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT`);
  }
  await root.query(`ALTER ROLE ${role.count} CONNECTION LIMIT 2`);
  await root.query(`ALTER ROLE ${role.tally} CONNECTION LIMIT 8`);
  await root.query(`ALTER ROLE ${role.count} SET statement_timeout = '10s'`);
  const admin = open(url().toString(), 4);
  await admin.query(`CREATE SCHEMA ${prefix} AUTHORIZATION ${role.owner}`);
  await admin.query(`GRANT ${role.viewowner} TO ${role.owner} WITH ADMIN TRUE, INHERIT FALSE, SET FALSE`);

  const temp = mkdtempSync(path.join(tmpdir(), `${prefix}-`));
  try {
    const order = JSON.parse(readFileSync(path.join(ROOT, "db/operations/migration-order.json"), "utf8")) as { order: { file: string }[] };
    order.order = order.order.filter((entry) => !last || entry.file <= last);
    writeFileSync(path.join(temp, "order.json"), JSON.stringify(order));
    const target = url(role.owner);
    target.searchParams.delete("options");
    await promisify(execFile)(process.execPath, [path.join(ROOT, "scripts/db/migrate.mjs"), "apply", "--throwaway-db", db], {
      env: {
        ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(PG|NODE_)/.test(name))),
        NODE_ENV: "test", YULA_MIGRATE_TARGET: "test", MIGRATION_DATABASE_URL: target.toString(), YULA_MIGRATE_SCHEMA: prefix,
        YULA_MIGRATE_INTAKE_ROLE: role.intake, YULA_MIGRATE_MAIL_ROLE: role.mail, YULA_MIGRATE_PURGE_ROLE: role.purge,
        YULA_MIGRATE_COUNT_ROLE: role.count, YULA_MIGRATE_TALLY_ROLE: role.tally, YULA_MIGRATE_VIEW_OWNER_ROLE: role.viewowner,
        ...(last ? { YULA_MIGRATE_ORDER_FILE: path.join(temp, "order.json") } : {}),
      } as NodeJS.ProcessEnv,
    });
  } finally {
    rmSync(temp, { recursive: true });
  }
  const [owner, intake, mail, purge, count, tally] = [role.owner, role.intake, role.mail, role.purge, role.count, role.tally].map((name) => open(url(name).toString(), name === role.count ? 1 : 5));
  return {
    role, admin, owner, intake, mail, purge, count, tally,
    apply: async (sql) => {
      const client = await owner.connect();
      try {
        await client.query(`BEGIN; ${(["intake", "mail", "purge", "count", "tally"] as const).map((name) => `SELECT set_config('yulalab.${name}_role', '${role[name]}', true);`).join(" ")}
          SELECT set_config('yulalab.view_owner_role', '${role.viewowner}', true); ${sql}; COMMIT`);
      } finally {
        client.release(true);
      }
    },
    close: async () => {
      closing = true;
      for (const pool of [owner, intake, mail, purge, count, tally, admin]) await pool.end();
      await drop();
      await root.end();
    },
  };
}
