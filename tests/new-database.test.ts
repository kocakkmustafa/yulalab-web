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
const roles = { owner_role: "t_nd_owner", view_owner_role: "t_nd_viewowner", intake_role: "t_nd_intake", mail_role: "t_nd_mail", purge_role: "t_nd_purge", count_role: "t_nd_count", tally_role: "t_nd_tally", plan_role: "t_nd_plan", backup_role: "t_nd_backup", desk_role: "t_nd_desk" };
const far = { host: "db.example.org", port: 5432, database: "site", admin: "postgres", certificate: "system", schema: "t_nd", ...roles };

let temp: string;
let root: Client;
let server: URL;
const names = (more: Record<string, unknown> = {}) => {
  const where = path.join(temp, `${Math.random().toString(36).slice(2)}.json`);
  writeFileSync(where, JSON.stringify({ ...far, host: server.hostname, port: Number(server.port || 5432), database: DB, admin: "t_nd_admin", this_computer: true, ...more }));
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
    ["localhost without the word that it is this computer", { this_computer: undefined }, "localhost needs"], ["a far host with that word", { host: "db.example.org" }, "localhost needs"],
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

it("each password step sets the password of its own login, as the admin", () => {
  for (const [step, role] of Object.entries({ "password-plan": "plan_role", "password-form": "intake_role", "password-mail": "mail_role", "password-count": "count_role", "password-tally": "tally_role", "password-desk": "desk_role", "password-backup": "backup_role", "password-purge": "purge_role" } as const)) {
    const [, args] = command(far, step) as [string, string[]];
    expect([args[0].includes("user=postgres "), args.at(-1)], step).toEqual([true, `\\password ${roles[role]}`]);
  }
});

describe("the answer of a step that ended well is still judged", () => {
  /** A psql that says what it is told and ends well. */
  const said = (step: string, out: string, err = "") => {
    const bin = mkdtempSync(path.join(temp, "bin-"));
    writeFileSync(path.join(bin, "psql"), `#!/bin/sh\ncat <<'X'\n${out}\nX\n${err ? `echo '${err}' >&2\n` : ""}`, { mode: 0o755 });
    return tool([names(), step], { PATH: `${bin}:${process.env.PATH}` });
  };
  const second = (notes: number, key: string) => `done: the form role changes no data request any more. Completion key: ${key}\nstaff notes that do not fit their request: ${notes} (has to be 0); without its product, from an older release: 0; proven requests still open: 0`;
  const SECOND = "second-step-0023-new-code-is-live-and-read-back";
  it.each<[string, string, string, string, number]>([
    ["a password in the strong form", "password-form", "scram-sha-256", "", 0], ["in the old form", "password-form", "md5", "", 1],
    ["an empty password", "password-form", "scram-sha-256", "NOTICE: empty string is not a valid password, clearing password", 1],
    ["the second step", SECOND, second(0, "stored, ends 2027-01-01T00:00Z"), "", 0], ["with a note too many", SECOND, second(2, "stored, ends 2027-01-01T00:00Z"), "", 1],
    ["without a key", SECOND, second(0, "NONE: closing a request"), "", 1], ["with an old key", SECOND, second(0, "ENDED 2026-01-01T00:00Z"), "", 1],
    ["a list that stops early", "tables", "done", "", 1], ["the rights", "rights", " info | view body | 17 x", "", 0],
  ])("%s", (_, step, out, err, status) => {
    const run = said(step, out, err);
    expect([run.status, run.out.includes(`STEP GOOD: ${step}`)]).toEqual([status, status === 0]);
    expect(run.out.includes("NOT compared")).toBe(step === "rights");
  });

  it("the list of the steps keeps the special ones apart", () => {
    const [first, apart] = tool([names(), "nothing"]).err.split("only when a page names it:");
    for (const step of [SECOND, "password-purge", "role-paths-back", "take-owner-back"]) expect([first.includes(step), apart.includes(step)], step).toEqual([false, true]);
  });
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
    expect(tool([names(), "rights"]).out).toMatch(/RED[^\n]*t_nd_desk/); // made with the others, but still closed
    good("desk-access");
    const first = tool([names(), "rights"]);
    const superusers = [...first.out.matchAll(/RED[^\n]*other role with power[^\n]*/g)].map((m) => m[0].split("|").map((cell) => cell.trim()).at(-1)!);
    expect(superusers.length, await known()).toBeGreaterThan(0);
    expect(superusers.filter((one) => one.includes("t_nd_"))).toEqual([]); // whoever was here before is accepted, never one of ours
    const accepted = { known: superusers.join(";") };
    good("rights", {}, accepted);
    good("completion-key", { DATA_REQUEST_COMPLETION_SECRET: randomBytes(32).toString("hex"), DATA_REQUEST_COMPLETION_EXPIRES_AT: `${new Date(Date.now() + 60 * 864e5).toISOString().slice(0, 10)}T00:00:00Z` });
    // The admin of a step that broke in the middle keeps the owner's rights until they are taken back.
    const asOwner = async () => (await root.query<{ yes: boolean }>("SELECT pg_has_role('t_nd_admin', $1, 'SET') AS yes", [roles.owner_role])).rows[0].yes;
    expect(await asOwner()).toBe(false);
    const broken = tool([names(), "completion-key"], { DATA_REQUEST_COMPLETION_SECRET: "x", DATA_REQUEST_COMPLETION_EXPIRES_AT: "2020-01-01T00:00:00Z" });
    expect([broken.status, await asOwner()]).toEqual([1, true]);
    expect(broken.err).toContain("NOW, whatever the error was: the step take-owner-back");
    expect(tool([names(accepted), "rights"]).status).toBe(1);
    good("take-owner-back");
    expect(await asOwner()).toBe(false);
    good("role-paths");
    expect(tool([names(accepted), "rights"]).status).toBe(1);
    good("rights-with-paths", {}, accepted);
    expect(good("first-row").out).toContain("INSERT 0 1");
    // A provider's admin may do more than ours needs. What was accepted once stays accepted when a role of ours is added later.
    await root.query("ALTER ROLE t_nd_admin REPLICATION");
    const more = tool([names(accepted), "rights-with-paths"]).out.match(/^ *RED[^\n]*\| (t_nd_admin=[^\n|]*?) *$/m)?.[1];
    expect(more).toBe("t_nd_admin=bypassrls replication owner of the database");
    good("backup-access");
    expect(tool([names(accepted), "rights-with-paths"]).status).toBe(1); // an access nobody named
    good("rights-with-paths-and-backup", {}, { known: `${accepted.known};${more}` });
    await root.query("ALTER ROLE t_nd_admin NOREPLICATION");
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

it("a remark of this computer does not make a good password step red, an empty password does", async () => {
  const { judge, STEPS } = await import("../scripts/db/new-database.mjs") as unknown as { judge: { password: (text: string, notes: string) => string | null }; STEPS: object };
  expect(judge.password(" scram-sha-256\n", 'WARNING: password file "/x/.pgpass" has group or world access')).toBeNull();
  expect(judge.password(" scram-sha-256\n", "NOTICE:  empty string is not a valid password, clearing password")).toContain("empty password");
  expect(Object.keys(STEPS)).toContain("role-paths");
  const usage = spawnSync(process.execPath, [path.resolve(import.meta.dirname, "../scripts/db/new-database.mjs")], { encoding: "utf8" }).stderr;
  expect(/in this order: (.*)/.exec(usage)![1]).not.toContain("-paths"); // Only with Hyperdrive: a page names them.
  expect(/only when a page names it: (.*)/.exec(usage)![1]).toContain("role-paths · rights-with-paths");
});
