#!/usr/bin/env node
/**
 * The steps of docs/operations/empty-target-accesses.md for a new, empty database, one short command each, the same in every shell.
 *
 *   node scripts/db/new-database.mjs <file> <step> [--show]
 *
 * <file> lies outside the repository and holds names only, never a password:
 *   {"host": "", "port": 5432, "database": "", "admin": "", "certificate": "system", "schema": "", "owner_role": "", "view_owner_role": "",
 *    "intake_role": "", "mail_role": "", "purge_role": "", "count_role": "", "tally_role": "", "plan_role": "", "backup_role": "", "desk_role": ""}
 *   certificate   "system", or the full path of the provider's own certificate file
 *   this_computer  true, and only then, when host is localhost: that way is not checked by a certificate (a rehearsal, a restore)
 *   login_suffix  optional: what a session pooler wants behind the name of every login, for example ".abcd"
 *   known         optional: accepted red lines of the rights table, word for word
 *
 * psql asks for the password itself. --show prints the command and runs nothing. Exit: 0 good · 1 the step failed · 2 refused, nothing was run.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = realpathSync(path.resolve(import.meta.dirname, "../.."));
const SITE = ["owner_role", "view_owner_role", "intake_role", "mail_role", "purge_role", "count_role", "tally_role"];
const NAMES = ["schema", ...SITE, "plan_role", "backup_role", "desk_role"];
const NEEDED = ["host", "port", "database", "admin", "certificate", ...NAMES];
const OPTIONAL = ["login_suffix", "known", "this_computer"];
const PLAIN = /^[a-z_][a-z0-9_]{0,62}$/;
const LOCAL = ["localhost", "127.0.0.1"];

/** What is wrong with the file, without repeating a value: somebody may have pasted a password. */
export function faults(it, certificateIsThere = existsSync) {
  if (!it || typeof it !== "object" || Array.isArray(it)) return ["the file is not one object"];
  const out = [];
  for (const name of NEEDED) if (!(name in it)) out.push(`missing: ${name}`);
  const strange = Object.keys(it).filter((name) => ![...NEEDED, ...OPTIONAL].includes(name)).length;
  if (strange) out.push(`${strange} name(s) this file does not know; a password never stands in it`);
  if (out.length) return out;
  if (typeof it.host !== "string" || !/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(it.host)) out.push("host is not a plain host name");
  if (!Number.isInteger(it.port) || it.port < 1 || it.port > 65535) out.push("port is not a number");
  if (it.port === 6543) out.push("port 6543 is the transaction pooler: take the direct or the session connection");
  for (const name of ["database", "admin"]) if (typeof it[name] !== "string" || !/^[A-Za-z_][A-Za-z0-9_-]{0,62}$/.test(it[name])) out.push(`${name} is not a plain name`);
  for (const name of NAMES) if (typeof it[name] !== "string" || !PLAIN.test(it[name])) out.push(`${name} is not a plain lowercase name`);
  if (new Set([it.admin, ...NAMES.map((name) => it[name])]).size !== NAMES.length + 1) out.push("two names are the same");
  if ("login_suffix" in it && (typeof it.login_suffix !== "string" || !/^\.[a-z0-9]{1,40}$/.test(it.login_suffix))) out.push("login_suffix is a dot and letters or digits");
  // A tunnel to a far database also says localhost, and its certificate would then go unchecked without a word.
  if (LOCAL.includes(it.host) !== (it.this_computer === true)) out.push('localhost needs "this_computer": true, and no other host may have it');
  if ("known" in it && typeof it.known !== "string") out.push("known is a text");
  if (it.certificate !== "system") {
    if (typeof it.certificate !== "string" || !/^\/[^\s'\\]+$/.test(it.certificate)) out.push('certificate is "system" or a full path without spaces');
    else if (!certificateIsThere(it.certificate)) out.push("the certificate file is not there");
  }
  return out;
}

const address = (it, login) => [`host=${it.host}`, `port=${it.port}`, `dbname=${it.database}`, `user=${login}${it.login_suffix ?? ""}`,
  ...(LOCAL.includes(it.host) ? [] : ["sslmode=verify-full", `sslrootcert=${it.certificate}`])].join(" ");
const sets = (it, names) => names.map((name) => `--set=${name}=${it[name]}`);
const file = (name) => ["--file", `db/operations/${name}`];

/** After a step that prints a list, what the list has to say. */
export const judge = {
  tables(text) {
    // psql also repeats what it was told ("Output format is unaligned."): only the lines of state count.
    const [want, got] = [readFileSync(path.join(ROOT, "docs/operations/empty-target-state.txt"), "utf8"), text]
      .map((t) => t.split("\n").map((line) => line.trim().replace(/\s+/g, " ")).filter((line) => /^\w+ tables \d/.test(line)));
    const at = want.findIndex((line, i) => line !== got[i]);
    if (at >= 0 || got.length !== want.length || !/^done/m.test(text)) return `NOT THE SAME as docs/operations/empty-target-state.txt${at >= 0 ? `, first at: ${want[at]}` : ""}`;
    return null;
  },
  state(text) {
    const order = JSON.parse(readFileSync(path.join(ROOT, "db/operations/migration-order.json"), "utf8")).order.map((one) => one.file);
    const said = new Map([...text.matchAll(/^\d+,(\d{4}_\w+\.sql),([^,]+),/gm)].map((m) => [m[1], m[2]]));
    const wrong = order.filter((name) => said.get(name) !== (name === "0004_studio_qualified_event.sql" ? "belirsiz" : "uygulanmış"));
    return wrong.length ? `NOT APPLIED or not readable: ${wrong.join(", ")}` : null;
  },
  password: (text, notes) => (!/^ *scram-sha-256$/m.test(text) ? "password_encryption is not scram-sha-256: a password typed now is stored in the old, weak form; ask the provider"
    : /empty|clearing password/i.test(notes) ? "an empty password is taken away again: type a real one" : null),
  second(text) {
    if (!/^staff notes that do not fit their request: 0 /m.test(text)) return "the right is taken back, but there are staff notes that do not fit their request: nobody acts on a request before each open one was looked at";
    return /Completion key: stored, ends /.test(text) ? null : "the right is taken back, but no valid completion key is stored: closing a request answers 503 until completion-key ran";
  },
  /** No fault, but said aloud: on a version of PostgreSQL without a record the text of the views is only shown. */
  rights(text) {
    if (/^ *info +\| view body /m.test(text)) console.log("NOTE: the text of the views was NOT compared: this version of PostgreSQL has no record (empty-target-accesses.md, section 2). Everything else was.");
    return null;
  },
};
/** Only when a page names one of them, never part of the way of a new database. */
const APART = ["role-paths", "rights-with-paths", "rights-with-paths-and-backup", "take-owner-back", "role-paths-back", "second-step-0023-new-code-is-live-and-read-back", "rights-after-0023", "rights-after-0023-with-paths", "password-purge"];

const password = (role) => ({ login: "admin", judge: "password", args: (it) => ["-c", "SHOW password_encryption", "-c", `\\password ${it[role]}`], says: "type it twice; the first line must say scram-sha-256" });
const rights = (more = []) => ({ login: "plan_role", judge: "rights", args: (it) => [...sets(it, ["schema", ...SITE, "plan_role", "desk_role"]), `--set=admin_role=${it.admin}`, ...(it.known ? [`--set=known=${it.known}`] : []),
  ...more.flatMap((one) => (one === "backup_role" ? sets(it, [one]) : [`--set=${one}=done`])), ...file("read-effective-rights.sql")], says: "GREEN" });

/** The owner has no password: the admin takes that role for these commands only and gives it back. */
const asOwner = (it, ...inner) => ["-c", `GRANT ${it.owner_role} TO CURRENT_USER WITH INHERIT FALSE, SET TRUE`, "-c", `SET ROLE ${it.owner_role}`, ...inner,
  "-c", "RESET ROLE", "-c", `REVOKE ${it.owner_role} FROM CURRENT_USER`];

/** step -> which login, which arguments. In the order of the document. */
export const STEPS = {
  "roles": { login: "admin", args: (it) => [...sets(it, ["schema", ...SITE, "desk_role"]), ...file("prepare-empty-target.sql")], says: "eight roles without a password, one empty schema" },
  "tables": { login: "admin", args: (it) => [...sets(it, ["schema", ...SITE]), ...file("apply-empty-target.sql")], judge: "tables", says: "every migration, line for line as recorded" },
  "plan-access": { login: "admin", args: (it) => [...sets(it, ["schema", "owner_role", "plan_role"]), ...file("access-plan.sql")] },
  "desk-access": { login: "admin", args: (it) => [...sets(it, ["schema", "owner_role", "desk_role"]), ...file("access-desk.sql")] },
  "password-plan": password("plan_role"),
  "state": { login: "plan_role", // In the session itself, not as a start option: a pooler may not pass that on.
    args: (it) => ["--csv", "-c", `SET search_path TO ${it.schema}`, ...file("read-live-state.sql")], judge: "state", says: "every file applied; 0004_studio leaves no trace of its own" },
  "rights": rights(),
  "password-form": password("intake_role"),
  "password-mail": password("mail_role"),
  "password-count": password("count_role"),
  "password-tally": password("tally_role"),
  "password-desk": password("desk_role"),
  "completion-key": { login: "admin", owner: true, secret: "DATA_REQUEST_COMPLETION_SECRET", args: (it) => ["--set=ON_ERROR_STOP=1", ...sets(it, ["schema"]), `--set=expires_at=${process.env.DATA_REQUEST_COMPLETION_EXPIRES_AT}`,
    ...asOwner(it, ...file("set-completion-key.sql"))] },
  "take-owner-back": { login: "admin", args: (it) => ["-c", `REVOKE ${it.owner_role} FROM CURRENT_USER`], says: "only after an error of completion-key or of the second step of 0023" },
  "role-paths": { login: "admin", args: (it) => [...sets(it, ["schema", "intake_role", "mail_role", "purge_role", "tally_role"]), ...file("set-role-paths.sql")] },
  "role-paths-back": { login: "admin", args: (it) => [...sets(it, ["schema", "intake_role", "mail_role", "purge_role", "tally_role"]), "--set=remove=yes", ...file("set-role-paths.sql")] },
  "rights-with-paths": rights(["role_paths"]),
  "first-row": { login: "mail_role", args: (it) => ["-c", `INSERT INTO ${it.schema}.mail_quota_hours (hour) VALUES (date_trunc('hour', now(), 'UTC'))`], says: "INSERT 0 1; a counter without a person" },
  "backup-access": { login: "admin", args: (it) => [...sets(it, ["schema", "owner_role", "backup_role"]), ...file("access-backup.sql")] },
  "password-backup": password("backup_role"),
  "rights-with-backup": rights(["backup_role"]),
  "rights-with-paths-and-backup": rights(["role_paths", "backup_role"]),
  // Whoever types this name says what the file asks to be confirmed; its header has the conditions.
  "second-step-0023-new-code-is-live-and-read-back": { login: "admin", owner: true, judge: "second", args: (it) => [...sets(it, ["schema", "intake_role"]), "--set=confirm=new-code-is-live-and-read-back",
    ...asOwner(it, ...file("second-step-0023-request-rights.sql"))] },
  "rights-after-0023": rights(["backup_role", "second_step_0023"]),
  "rights-after-0023-with-paths": rights(["role_paths", "backup_role", "second_step_0023"]),
  "password-purge": { ...password("purge_role"), says: "only with the founder's written word for deletion" },
};

export function command(it, name) {
  const step = STEPS[name];
  return ["psql", [address(it, it[step.login]), "--no-psqlrc", "--set=ON_ERROR_STOP=1", ...step.args(it)]];
}

function main([where, name, ...rest]) {
  const refuse = (...lines) => { console.error(["REFUSED, nothing was run", ...lines].join("\n  ")); return 2; };
  if (!where || !Object.hasOwn(STEPS, name ?? "") || rest.some((one) => one !== "--show") || rest.length > 1) {
    return refuse("usage: node scripts/db/new-database.mjs <file> <step> [--show]", `steps, in this order: ${Object.keys(STEPS).filter((one) => !APART.includes(one)).join(" · ")}`, `only when a page names it: ${APART.join(" · ")}`);
  }
  let it;
  try {
    const real = realpathSync(where);
    if (real.startsWith(ROOT + path.sep)) return refuse("the file with the names lies outside the repository");
    it = JSON.parse(readFileSync(real, "utf8"));
  } catch {
    return refuse("the file is not there or is no JSON");
  }
  const wrong = faults(it);
  if (wrong.length) return refuse(...wrong);
  const step = STEPS[name];
  const show = rest.length > 0;
  if (step.secret && !show) {
    if (!process.env[step.secret]) return refuse(`${step.secret} is not set in this window: read -rs ${step.secret} && export ${step.secret}`);
    if (!/^\d{4}-\d\d-\d\dT00:00:00Z$/.test(process.env.DATA_REQUEST_COMPLETION_EXPIRES_AT ?? "")) return refuse("DATA_REQUEST_COMPLETION_EXPIRES_AT is not set as <YYYY-MM-DD>T00:00:00Z");
  }
  const [program, args] = command(it, name);
  if (show) { console.log([program, ...args.map((a) => `'${a.replaceAll("'", `'\\''`)}'`)].join(" ")); return 0; }
  // Nothing of the shell may lead psql elsewhere: only what the address names counts.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("PG")));
  const run = spawnSync(program, args, { cwd: ROOT, env, encoding: "utf8", stdio: ["inherit", step.judge ? "pipe" : "inherit", step.judge === "password" ? "pipe" : "inherit"], maxBuffer: 1 << 26 });
  if (step.judge && run.stdout) process.stdout.write(run.stdout);
  if (run.stderr) process.stderr.write(run.stderr);
  if (run.error || run.status !== 0) { console.error(`STEP FAILED: ${name}${run.error ? " (is psql installed?)" : ""}${step.owner ? "\nNOW, whatever the error was: the step take-owner-back, or the admin keeps the rights of the owner" : ""}`); return 1; }
  const verdict = step.judge ? judge[step.judge](run.stdout, run.stderr ?? "") : null;
  if (verdict) { console.error(`STEP FAILED: ${name}: ${verdict}`); return 1; }
  console.log(`STEP GOOD: ${name}${step.says ? ` (${step.says})` : ""}`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) process.exitCode = main(process.argv.slice(2));
