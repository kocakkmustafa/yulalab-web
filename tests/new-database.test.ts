import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { command, faults, STEPS } from "../scripts/db/new-database.mjs";
import { testDatabaseUrl } from "./helpers/attribution-db";

/** The commands of the founder's own window, run word for word on a throwaway database whose admin is no superuser. */
vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });
const ROOT = path.resolve(import.meta.dirname, "..");
const TOOL = path.join(ROOT, "scripts/db/new-database.mjs");
const DB = "t_nd_db";
const roles = { owner_role: "t_nd_owner", view_owner_role: "t_nd_viewowner", intake_role: "t_nd_intake", mail_role: "t_nd_mail", purge_role: "t_nd_purge", count_role: "t_nd_count", plan_role: "t_nd_plan", backup_role: "t_nd_backup" };
const far = { host: "db.example.org", port: 5432, database: "site", admin: "postgres", certificate: "system", schema: "t_nd", ...roles };

let temp: string;
let root: Client;
let server: URL;
const names = (more: Record<string, unknown> = {}) => {
  const where = path.join(temp, `${Math.random().toString(36).slice(2)}.json`);
  writeFileSync(where, JSON.stringify({ ...far, host: server.hostname, port: Number(server.port || 5432), database: DB, admin: "t_nd_admin", ...more }));
  return where;
};
const tool = (args: string[], env: Record<string, string> = {}) => {
  const run = spawnSync(process.execPath, [TOOL, ...args], { encoding: "utf8", cwd: temp, timeout: 120_000,
    env: { PATH: process.env.PATH, HOME: temp, PGDATABASE: "elsewhere", PGOPTIONS: "-c search_path=elsewhere", ...env } as unknown as NodeJS.ProcessEnv });
  return { status: run.status, out: run.stdout, err: run.stderr };
};
const dropAll = async () => {
  await root.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
  for (const role of [...Object.values(roles), "t_nd_admin"]) await root.query(`DROP ROLE IF EXISTS ${role}`);
};

beforeAll(async () => {
  temp = mkdtempSync(path.join(tmpdir(), "yl-nd-"));
  server = new URL(testDatabaseUrl("public"));
  expect(["localhost", "127.0.0.1"]).toContain(server.hostname); // drops a database by name
  root = new Client({ connectionString: server.toString() });
  await root.connect();
  await dropAll();
  await root.query("CREATE ROLE t_nd_admin LOGIN NOSUPERUSER CREATEROLE BYPASSRLS");
  await root.query(`CREATE DATABASE ${DB} OWNER t_nd_admin`);
});
afterAll(async () => {
  await dropAll();
  await root.end();
  rmSync(temp, { recursive: true, force: true });
});

describe("refuses before anything runs", () => {
  it.each<[string, Record<string, unknown>, string]>([
    ["a password", { password: "made-up-secret" }, "1 name(s) this file does not know"],
    ["an address with a login", { host: "postgres:made-up-secret@db.example.org" }, "host is not a plain host name"],
    ["the transaction pooler", { port: 6543 }, "transaction pooler"], ["a port as text", { port: "5432" }, "port is not a number"],
    ["two equal names", { mail_role: "t_nd_intake" }, "two names are the same"], ["a name with a quote", { schema: 'a"; DROP' }, "schema is not a plain lowercase name"],
    ["a missing certificate", { certificate: "/nowhere/ca.crt" }, "certificate file is not there"], ["a relative certificate", { certificate: "ca.crt" }, "full path"],
    ["a strange suffix", { login_suffix: " options=x" }, "login_suffix is a dot"], ["a missing name", { admin: undefined }, "missing: admin"],
  ])("%s", (_, more, why) => {
    const run = tool([names(more), "roles"]);
    expect([run.status, run.out]).toEqual([2, ""]);
    expect(run.err).toContain("REFUSED, nothing was run");
    expect(run.err).toContain(why);
    expect(run.err).not.toContain("made-up-secret");
  });

  it("an unknown step, a file inside the repository, no JSON, a key without its secret", () => {
    for (const args of [[], [names()], [names(), "everything"], [names(), "roles", "--force"], [path.join(ROOT, "package.json"), "roles"], [path.join(temp, "none.json"), "roles"], [names(), "completion-key"]]) {
      const run = tool(args);
      expect([run.status, run.out], args.join(" ")).toEqual([2, ""]);
    }
    expect(tool([names(), "completion-key"], { DATA_REQUEST_COMPLETION_SECRET: "x", DATA_REQUEST_COMPLETION_EXPIRES_AT: "soon" }).status).toBe(2);
  });
});

it("a far database is always checked by its certificate, also with the provider's own file and a pooler's login", () => {
  expect(faults(far)).toEqual([]);
  for (const step of Object.keys(STEPS)) {
    const [, args] = command({ ...far, certificate: "/k/ca.crt", login_suffix: ".abcd" }, step) as [string, string[]];
    expect(args[0], step).toMatch(/^host=db\.example\.org port=5432 dbname=site user=\w+\.abcd sslmode=verify-full sslrootcert=\/k\/ca\.crt$/);
  }
});

describe("on an empty database, in the order of the list", () => {
  const good = (step: string, env: Record<string, string> = {}, more: Record<string, unknown> = {}) => {
    const run = tool([names(more), step], env);
    expect([run.status, run.out.includes(`STEP GOOD: ${step}`)], `${step}\n${run.err}`).toEqual([0, true]);
    return run;
  };
  const known = async () => (await root.query<{ rolname: string }>("SELECT rolname FROM pg_roles WHERE rolname = current_user")).rows[0].rolname;

  it("--show runs nothing", async () => {
    expect(tool([names(), "roles", "--show"]).out).toContain("prepare-empty-target.sql");
    expect((await root.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [roles.owner_role])).rowCount).toBe(0);
  });

  it("a step too early is red", () => {
    expect(tool([names(), "tables"])).toMatchObject({ status: 1, err: expect.stringContaining("STEP FAILED: tables") });
  });

  it("goes through to the first row; the rights are red without their name and green with it", async () => {
    good("roles");
    good("plan-access");
    expect(tool([names(), "state"])).toMatchObject({ status: 1, err: expect.stringContaining("NOT APPLIED") });
    good("tables");
    expect(tool([names(), "tables"]).status).toBe(1); // a second time: refused by the file itself
    good("plan-access");
    good("state");
    const first = tool([names(), "rights"]);
    const superusers = [...first.out.matchAll(/RED[^\n]*other role with power[^\n]*/g)].map((m) => m[0].split("|").map((cell) => cell.trim()).at(-1)!);
    expect(superusers.length, await known()).toBeGreaterThan(0);
    const accepted = { known: superusers.join(";") };
    good("rights", {}, accepted);
    good("completion-key", { DATA_REQUEST_COMPLETION_SECRET: randomBytes(32).toString("hex"), DATA_REQUEST_COMPLETION_EXPIRES_AT: `${new Date(Date.now() + 60 * 864e5).toISOString().slice(0, 10)}T00:00:00Z` });
    good("role-paths");
    expect(tool([names(accepted), "rights"]).status).toBe(1);
    good("rights-with-paths", {}, accepted);
    expect(good("first-row").out).toContain("INSERT 0 1");
    good("backup-access");
    expect(tool([names(accepted), "rights-with-paths"]).status).toBe(1); // an access nobody named
    good("rights-with-paths-and-backup", {}, accepted);
    expect(tool([names(accepted), "rights-with-backup"]).status).toBe(1); // the paths stand and nobody named them
    expect(tool([names(accepted), "rights-after-0023-with-paths"]).status).toBe(1); // the second step has not run
    good("second-step-0023-new-code-is-live-and-read-back");
    good("rights-after-0023-with-paths", {}, accepted);
    good("role-paths-back");
    good("rights-after-0023", {}, accepted);
    expect(tool([names(accepted), "rights-with-backup"]).status).toBe(1);
  });
});
