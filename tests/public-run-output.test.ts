import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * YL-074: the runs of a public repository are public, log and summary alike. No workflow shows how many rows, people, mails or
 * copies a live system holds; it says in words whether it worked. Whoever holds a secret can reach something live, so every
 * step of a workflow with a secret stands in REVIEWED, together with the scripts of ours it starts. A new step, a changed command or
 * a changed script is red here until somebody has read what it shows.
 *
 * Red? Read the step (or the script) for every way out: echo, printf, tee, cat, console, the summary, the messages of psql and
 * curl, file names, error texts. No number that comes from a live system, no address, no login. Then put the new print here.
 */
const ROOT = path.resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
const WORKFLOWS = readdirSync(path.join(ROOT, ".github/workflows")).filter((file) => /\.ya?ml$/.test(file)).sort();

/** `workflow › job › step` -> print. */
const REVIEWED: Record<string, string> = {
  "backup-age.yml › above the jobs": "50ff87accb87",
  "backup-age.yml › age › Ask the private target": "b98cd9768158",
  "backup-age.yml › age › Checkout": "0d7a23a1d54d",
  "backup-age.yml › age › Set up pinned Node": "454601cbab3c",
  "backup-age.yml › age › outside the steps": "6f93de30bac3",
  "db-backup.yml › above the jobs": "a1978b1bb53f",
  "db-backup.yml › backup › Checkout": "0d7a23a1d54d",
  "db-backup.yml › backup › Encrypted backup (output outside the checkout)": "f39668077dd5",
  "db-backup.yml › backup › Guard, the secrets must exist (fails red when one is missing)": "914fc71cfddf",
  "db-backup.yml › backup › Install the pg_dump client (same major as the server) and age": "786ca6b3e443",
  "db-backup.yml › backup › No memory image of a crashed program (it would hold plain data)": "10f2ec8e766f",
  "db-backup.yml › backup › Send to the private target, read back whole, compare": "d353bf6ffa6a",
  "db-backup.yml › backup › Set up pinned Node": "454601cbab3c",
  "db-backup.yml › backup › The provider's own certificate authority, when it has one (a public file, no secret)": "3b583045a5d0",
  "db-backup.yml › backup › outside the steps": "38ec15b6bc3d",
  "job-heartbeat.yml › above the jobs": "41e3f64244d8",
  "job-heartbeat.yml › heartbeat › Check out the workflow files and the script": "d4a296958e09",
  "job-heartbeat.yml › heartbeat › Read the last scheduled run of every watched workflow": "00affb5a3c78",
  "job-heartbeat.yml › heartbeat › outside the steps": "5355b2be9c2f",
  "mail-drain.yml › above the jobs": "f66b22d8d71f",
  "mail-drain.yml › drain › Check the secret and the target exist": "945254116335",
  "mail-drain.yml › drain › Drain the outbox": "012b8c808eb4",
  "mail-drain.yml › drain › outside the steps": "26499e3503b9",
  "purge-count.yml › above the jobs": "1f647db5c5c1",
  "purge-count.yml › count › Check the secret exists and the schema name is plain": "d9492de984e4",
  "purge-count.yml › count › Checkout": "5182a4d7fc5d",
  "purge-count.yml › count › Look at every table with a period, without a number": "65aa146b07cf",
  "purge-count.yml › count › The provider's own certificate authority, when it has one (a public file, no secret)": "febc154d503d",
  "purge-count.yml › count › outside the steps": "0c6b24e47192",
  "purge-db.yml › above the jobs": "f35e40e8214c",
  "purge-db.yml › purge › Run purge_expired (dry-run unless confirmed)": "6c052db4832f",
  "purge-db.yml › purge › The provider's own certificate authority, when it has one (a public file, no secret)": "febc154d503d",
  "purge-db.yml › purge › Validate inputs and check the secret exists": "f67428d0754f",
  "purge-db.yml › purge › outside the steps": "8e1f8cc73b9c",
};

/** File -> its print. */
const REVIEWED_SCRIPTS: Record<string, string> = {
  "db/operations/read-count-visibility.sql": "2211be45d794",
  "scripts/backup/lib-pgurl.sh": "214db189a185",
  "scripts/backup/pg-backup.sh": "26a6ddd29607",
  "scripts/backup/pgurl.pl": "4b0a2b3db1a6",
  "scripts/backup/private-target.mjs": "46feae803f0b",
  "scripts/ops/job-alarm.mjs": "5436c2cd0fbf",
  "scripts/ops/job-heartbeat.mjs": "9aebc59ebc31",
};

const print = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 12);
const withoutComments = (text: string) => text.split("\n").filter((line) => line.trim() && !/^\s*#/.test(line)).join("\n");
const SECRET = /\bsecrets\b\s*(\.|\[|:|\))/i;

/**
 * Every part of a workflow that holds a secret anywhere, not only the step that names it: a later step or job can show what
 * another left behind, and a setting above the jobs or outside the steps can make a shell tell everything. Comments count inside
 * a job: a line that looks like one can be text that is printed.
 */
function secretSteps(file: string, text: string): Record<string, string> {
  type Job = { name: string; parts: Record<string, string[]> };
  const above: string[] = [];
  const jobs: Job[] = [];
  let inJobs = false;
  let inSteps = false;
  let part = "";
  for (const line of text.split("\n")) {
    const comment = /^\s*#/.test(line);
    if (comment || !line.trim()) {
      if (inJobs && part) jobs.at(-1)?.parts[part]?.push(line);
      continue;
    }
    if (/^\S/.test(line)) inJobs = /^['"]?jobs['"]?:/.test(line);
    if (!inJobs || /^\S/.test(line)) {
      above.push(line);
      continue;
    }
    if (/^ {2}[^\s-]/.test(line)) {
      jobs.push({ name: line.trim().replace(/:.*$/, ""), parts: {} });
      inSteps = false;
    }
    const job = jobs.at(-1);
    if (!job) throw new Error(`${file}: the jobs are not set in by two spaces`);
    if (/^ {0,4}[^\s-]/.test(line)) {
      inSteps = /^ {4}steps:\s*$/.test(line);
      part = "outside the steps";
    } else if (inSteps && /^ {4,6}- /.test(line)) {
      const name = /^ *- name:\s*(.+)$/.exec(line)?.[1] ?? "step without a name";
      part = name;
      for (let n = 2; job.parts[part]; n += 1) part = `${name} (${n})`;
    }
    (job.parts[part] ??= []).push(line);
  }
  if (!SECRET.test(withoutComments(text))) return {};
  const found: Record<string, string> = { [`${file} › above the jobs`]: above.join("\n") };
  for (const { name, parts } of jobs) {
    for (const [step, lines] of Object.entries(parts)) found[`${file} › ${name} › ${step}`] = lines.join("\n");
  }
  return found;
}

/** Ways of showing a number that need no reading: they are wrong in every step that reaches a database. */
function faults(step: string): string[] {
  const found: string[] = [];
  const lines = step.split("\n");
  lines.forEach((line, i) => {
    if (!/(^|[\s(|;&])(psql|pg_dump)\s/.test(line) || /--version|^ *(- )?name:/.test(line)) return;
    const kept = /\$\([^)]*psql/.test(line) || /^\s*\w+\(\) \{/.test(line);
    if (!kept) found.push(`line ${i + 1}: the answer goes straight to the log`);
    if (!/2>\s*\/dev\/null/.test(line)) found.push(`line ${i + 1}: the messages can name the server and the login`);
  });
  return found;
}

const CODE = "(?:mjs|cjs|js|ts|sh|py|pl)";
/** The scripts of ours a step starts, and every file they take in from there. */
function scriptsOf(step: string): string[] {
  const started = step.split("\n").filter((line) => !/^\s*(echo |said=)/.test(line)).join("\n"); // a sentence that names a script does not start it
  const files = new Set([...started.matchAll(new RegExp(`(?<![\\w./-])(?:\\./)?((?:scripts|db|tests|src|workers|\\.github)/[\\w./-]+\\.(?:sql|${CODE}))\\b`, "g"))].map((m) => m[1]));
  for (const file of files) {
    for (const [, other] of read(file).matchAll(new RegExp(`["'/]((?:\\.\\.?/)*[\\w-][\\w./-]*\\.${CODE})["']`, "g"))) {
      const found = path.posix.normalize(path.posix.join(path.posix.dirname(file), other));
      if (!found.startsWith("..") && existsSync(path.join(ROOT, found))) files.add(found);
    }
  }
  return [...files].sort();
}

const steps = Object.assign({}, ...WORKFLOWS.map((file) => secretSteps(file, read(`.github/workflows/${file}`)))) as Record<string, string>;
const scripts = [...new Set(Object.values(steps).flatMap(scriptsOf))].sort();

describe("a public run shows no number of a live system", () => {
  it("every step that holds a secret was read", () => {
    expect(Object.fromEntries(Object.entries(steps).map(([step, text]) => [step, print(text)]))).toEqual(REVIEWED);
  });

  it("every file such a step starts was read", () => {
    expect(Object.fromEntries(scripts.map((file) => [file, print(read(file))]))).toEqual(REVIEWED_SCRIPTS);
  });

  it.each(Object.keys(steps))("%s keeps the answer and the messages of the database to itself", (step) => {
    expect(faults(withoutComments(steps[step]))).toEqual([]);
  });
});

describe("the check itself", () => {
  const workflow = (body: string) => `on:\n  workflow_dispatch:\njobs:\n  a:\n    runs-on: ubuntu-24.04\n    steps:\n    - name: First\n      run: echo hello\n${body}`;

  it("finds a new step with a secret, however it is written", () => {
    expect(secretSteps("x.yml", workflow(""))).toEqual({});
    for (const value of ["${{ secrets.NEW }}", "${{ secrets['NEW'] }}", "${{ SECRETS.NEW }}", "${{ toJSON(secrets) }}"]) {
      expect(Object.keys(secretSteps("x.yml", workflow(`    - name: New\n      env:\n        A: ${value}\n      run: node x.mjs\n`))), value).toContain("x.yml › a › New");
    }
    const names = (text: string) => Object.keys(secretSteps("x.yml", text)).map((name) => name.replace("x.yml › ", ""));
    const two = "    - run: echo ${{ secrets.A }}\n";
    const after = "    - name: After\n      run: ls -l \"$BACKUP_DIR\"\n"; // names no secret, shows what the step before left
    const other = "  b:\n    needs: a\n    runs-on: ubuntu-24.04\n    steps:\n    - run: echo ${{ needs.a.outputs.n }}\n";
    expect(names(workflow(two + two + after + other))).toEqual(["above the jobs",
      ...["outside the steps", "First", "step without a name", "step without a name (2)", "After"].map((step) => `a › ${step}`), "b › outside the steps", "b › step without a name"]);
    expect(names(`env:\n  A: \${{ secrets.A }}\n${workflow("")}`)).toEqual(["above the jobs", "a › outside the steps", "a › First"]);
    expect(names("jobs:\n  a:\n    uses: ./.github/workflows/y.yml\n    secrets: inherit\n")).toEqual(["above the jobs", "a › outside the steps"]);
  });

  it("sees a line that only looks like a comment, and a setting above the jobs", () => {
    const step = "    - name: New\n      env:\n        A: ${{ secrets.A }}\n      run: |\n        cat <<END\n        # one\n        END\n";
    const before = secretSteps("x.yml", workflow(step));
    expect(secretSteps("x.yml", workflow(step.replace("# one", "# $rows")))["x.yml › a › New"]).not.toBe(before["x.yml › a › New"]);
    expect(secretSteps("x.yml", `env:\n  SHELLOPTS: xtrace\n${workflow(step)}`)["x.yml › above the jobs"]).not.toBe(before["x.yml › above the jobs"]);
  });

  it("names a count that goes to the log or the summary, and messages that are not hidden", () => {
    const count = 'psql "$DATABASE_URL" -c "SELECT target, affected FROM purge_expired(true)"';
    expect(faults(`        ${count} | tee "$GITHUB_STEP_SUMMARY"`)).toHaveLength(2);
    expect(faults(`        ${count} 2>/dev/null`)).toHaveLength(1);
    expect(faults(`        n="$(${count})"`)).toHaveLength(1);
    expect(faults(`        n="$(${count} 2>/dev/null)"`)).toEqual([]);
  });
});
