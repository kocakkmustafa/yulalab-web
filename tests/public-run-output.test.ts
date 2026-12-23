import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * YL-074: the runs of a public repository are public, log and summary alike. No workflow shows how many rows, people, mails or
 * copies a live system holds; it says in words whether it worked. Whoever holds a secret can reach something live, so every
 * step with a secret stands in REVIEWED, together with the scripts of ours it starts. A new step, a changed command or a
 * changed line of output is red here until somebody has read what it shows.
 *
 * Red? Read the step (or the script) for every way out: echo, printf, tee, cat, console, the summary, the messages of psql and
 * curl, file names, error texts. No number that comes from a live system, no address, no login. Then put the new print here.
 */
const ROOT = path.resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
const WORKFLOWS = readdirSync(path.join(ROOT, ".github/workflows")).filter((file) => /\.ya?ml$/.test(file)).sort();

/** `workflow › step` -> print of the step without its comments. */
const REVIEWED: Record<string, string> = {
  "backup-age.yml › Ask the private target": "f796b37617b2",
  "db-backup.yml › Encrypted backup (output outside the checkout)": "953656bf1f52",
  "db-backup.yml › Guard, the secrets must exist (fails red when one is missing)": "2817225d3f8a",
  "db-backup.yml › Send to the private target, read back whole, compare": "1fbea67f9b41",
  "job-heartbeat.yml › Read the last scheduled run of every watched workflow": "1c806e6cfe76",
  "mail-drain.yml › Check the secret and the target exist": "46c5f3f473d5",
  "mail-drain.yml › Drain the outbox": "85283d90feb4",
  "purge-count.yml › Check the secret exists and the schema name is plain": "181a2784e510",
  "purge-count.yml › Look at every table with a period, without a number": "c5b28e2521b9",
  "purge-db.yml › Run purge_expired (dry-run unless confirmed)": "931ba4becd16",
  "purge-db.yml › Validate inputs and check the secret exists": "accd2f4a63c3",
};

/** Script -> print of every line of it that can write something out. */
const REVIEWED_SCRIPTS: Record<string, string> = {
  "scripts/backup/lib-pgurl.sh": "d6934fd4a132",
  "scripts/backup/pg-backup.sh": "cc67bad8ef43",
  "scripts/backup/pgurl.pl": "b585cc0694f2",
  "scripts/backup/private-target.mjs": "6301dabe793a",
  "scripts/ops/job-alarm.mjs": "f1abe7533369",
  "scripts/ops/job-heartbeat.mjs": "40952dc007e8",
};

const print = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 12);
const withoutComments = (text: string) => text.split("\n").filter((line) => line.trim() && !/^\s*#/.test(line)).join("\n");
const COMMENT = /^\s*(#|\/\/|\*|\/\*)/;
const SECRET = /\bsecrets\b\s*(\.|\[|:|\))/;

/** The steps of one workflow that hold a secret. A secret outside a step reaches every step of the job, so it has a name of its own. */
function secretSteps(file: string, text: string): Record<string, string> {
  const found: Record<string, string> = {};
  let name = "outside the steps";
  const parts: Record<string, string[]> = { [name]: [] };
  let inSteps = false;
  let steps = 0;
  for (const line of withoutComments(text).split("\n")) {
    if (/^ {0,4}[^\s-]/.test(line)) {
      inSteps = /^ {4}steps:\s*$/.test(line);
      name = "outside the steps";
    } else if (inSteps && /^ {4,6}- /.test(line)) {
      name = `${/^ *- name:\s*(.+)$/.exec(line)?.[1] ?? "step without a name"}`;
      if (parts[name]) name = `${name} (${(steps += 1)})`;
      parts[name] = [];
    }
    parts[name].push(line);
  }
  for (const [step, lines] of Object.entries(parts)) if (SECRET.test(lines.join("\n"))) found[`${file} › ${step}`] = lines.join("\n");
  return found;
}

/** Ways of showing a number that need no reading: they are wrong in every step that reaches a database. */
function faults(step: string): string[] {
  const found: string[] = [];
  const lines = step.split("\n");
  lines.forEach((line, i) => {
    if (!/(^|[\s(|;&])(psql|pg_dump)\s/.test(line) || /--version/.test(line)) return;
    const kept = /\$\([^)]*psql/.test(line) || /^\s*\w+\(\) \{/.test(line);
    if (!kept) found.push(`line ${i + 1}: the answer goes straight to the log`);
    if (!/2>\s*\/dev\/null/.test(line)) found.push(`line ${i + 1}: the messages can name the server and the login`);
  });
  return found;
}

const SPEAKS = /console\.|process\.std|appendFile|\bnew Stop\(|\b(log|error|fail_guard|warn)\b\s*[("']|\b(print|die)\b|\becho\b|\bprintf\b|\bcat\b|\btee\b|::(error|warning|notice)|GITHUB_STEP_SUMMARY|\bset -[a-z]*x/;
/** The scripts of ours a step starts, and the files next to them that they take in. */
function scriptsOf(step: string): string[] {
  const started = step.split("\n").filter((line) => !/^\s*(echo |said=)/.test(line)).join("\n"); // a sentence that names a script does not start it
  const files = new Set([...started.matchAll(/\bscripts\/[\w./-]+\.(?:mjs|cjs|js|ts|sh|py|pl)\b/g)].map((m) => m[0]));
  for (const file of files) {
    const siblings = readdirSync(path.join(ROOT, path.dirname(file)));
    const code = read(file).split("\n").filter((line) => !COMMENT.test(line)).join("\n");
    for (const other of siblings) {
      if (/\.(mjs|cjs|js|ts|sh|py|pl)$/.test(other) && other !== path.basename(file) && (code.includes(`/${other}"`) || code.includes(`/${other}'`))) {
        files.add(path.posix.join(path.posix.dirname(file), other));
      }
    }
  }
  return [...files].sort();
}

const steps = Object.assign({}, ...WORKFLOWS.map((file) => secretSteps(file, read(`.github/workflows/${file}`)))) as Record<string, string>;
const scripts = [...new Set(Object.values(steps).flatMap(scriptsOf))].sort();
/** Each line that can write something out, and in a program the lines of the same statement below it. */
function spoken(file: string): string {
  const lines = read(file).split("\n").filter((line) => !COMMENT.test(line));
  const goesOn = file.endsWith(".sh") ? (line: string) => /\\$/.test(line) : (line: string) => !/[;{}]\s*$/.test(line);
  let open = false;
  return lines.filter((line) => {
    const taken = open || SPEAKS.test(line);
    open = taken && goesOn(line);
    return taken;
  }).join("\n");
}

describe("a public run shows no number of a live system", () => {
  it("every step that holds a secret was read", () => {
    expect(Object.fromEntries(Object.entries(steps).map(([step, text]) => [step, print(text)]))).toEqual(REVIEWED);
  });

  it("every line such a step's scripts can write was read", () => {
    expect(Object.fromEntries(scripts.map((file) => [file, print(spoken(file))]))).toEqual(REVIEWED_SCRIPTS);
  });

  it.each(Object.keys(steps))("%s keeps the answer and the messages of the database to itself", (step) => {
    expect(faults(steps[step])).toEqual([]);
  });
});

describe("the check itself", () => {
  const workflow = (body: string) => `on:\n  workflow_dispatch:\njobs:\n  a:\n    runs-on: ubuntu-24.04\n    steps:\n    - name: First\n      run: echo hello\n${body}`;

  it("finds a new step with a secret, however it is written", () => {
    expect(secretSteps("x.yml", workflow(""))).toEqual({});
    for (const value of ["${{ secrets.NEW }}", "${{ secrets['NEW'] }}", "${{ toJSON(secrets) }}"]) {
      expect(Object.keys(secretSteps("x.yml", workflow(`    - name: New\n      env:\n        A: ${value}\n      run: node x.mjs\n`))), value).toEqual(["x.yml › New"]);
    }
    const two = "    - run: echo ${{ secrets.A }}\n";
    expect(Object.keys(secretSteps("x.yml", workflow(two + two)))).toHaveLength(2);
    expect(Object.keys(secretSteps("x.yml", "on: push\nenv:\n  A: ${{ secrets.A }}\njobs:\n"))).toEqual(["x.yml › outside the steps"]);
    expect(Object.keys(secretSteps("x.yml", "jobs:\n  a:\n    uses: ./.github/workflows/y.yml\n    secrets: inherit\n"))).toEqual(["x.yml › outside the steps"]);
  });

  it("names a count that goes to the log or the summary, and messages that are not hidden", () => {
    const count = 'psql "$DATABASE_URL" -c "SELECT target, affected FROM purge_expired(true)"';
    expect(faults(`        ${count} | tee "$GITHUB_STEP_SUMMARY"`)).toHaveLength(2);
    expect(faults(`        ${count} 2>/dev/null`)).toHaveLength(1);
    expect(faults(`        n="$(${count})"`)).toHaveLength(1);
    expect(faults(`        n="$(${count} 2>/dev/null)"`)).toEqual([]);
  });
});
