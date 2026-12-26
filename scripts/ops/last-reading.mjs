#!/usr/bin/env node
/**
 * YL-084: the reading list for the last commit. One command lists every gate, open condition, switch, exception and review
 * receipt of the checked-out commit. No network: what GitHub, the task table and the panels know comes in as files, and what
 * was not given is said as NOT READ, never as green. docs/operations/final-candidate.md
 *
 *   node scripts/ops/last-reading.mjs ask <commit>       the commands that write the file for --github
 *   node scripts/ops/last-reading.mjs read <commit> [--github <file>] [--items <file>] [--sheet <file>] [--candidate] [--first-move]
 *
 * --first-move: the other version, the finished site with forms, database, mail and counting closed (cut-over-list.mjs). It asks for the
 * same, except for the rows of `FIRST_MOVE_ROWS` and `FIRST_MOVE_PARTS`, and shows each of them with its reason. Its answer never counts for the full version.
 *
 * Exit 0 nothing open and all read, 1 otherwise, 2 wrong use. Without --candidate it calls itself a rehearsal.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkSource, productionBuildEnv, readProfile } from "../cloudflare-profile.mjs";
import { checkCandidate } from "./cut-over-check.mjs";
import { FIRST_MOVE_NOT_ASKED } from "./cut-over-list.mjs";
import { checkSigners, SIGNERS } from "./release-list.mjs";

/** Workflows whose jobs must be green on the last commit: the checks of main, and the two clean outputs. */
export const GATES = ["ci.yml", "clean-builds.yml"];
/** Tasks that must be closed before the last commit is named (roadmap, row YL-084). */
export const CONDITIONS = ["YL-030", "YL-042", "YL-043", "YL-044", "YL-045", "YL-080", "YL-081", "YL-082", "YL-083", "YL-098"];
/**
 * Tasks whose event comes weeks after the move. They hold neither the candidate nor the signature under the last page, and each stands on
 * that page by its name. Only these: every other open task keeps its own place. A new name here is a decision, not a repair.
 */
export const NAMED_OPEN = ["YL-095", "YL-096", "YL-097", "YL-103", "YL-109"];
/** Rows of the acceptance table. A row that is gone would be missed by nobody, so a change of the number is a change here too. */
export const ROWS = 70;
/**
 * Rows of the acceptance table that say nothing about the first move, and why. Every other row is asked as for the full version, and so
 * is one of these as soon as it is met. A new name here is a decision, not a repair; one that the table does not have is open.
 */
export const FIRST_MOVE_ROWS = Object.freeze({
  "Forms and data requests work for users": "every form is closed and shows our mail address; the built pages are read for it",
  "Production secrets in the host": "of all of them this version needs the health secret alone; `cut-over-check.mjs check … --first-move` asks for it, and for the absence of the others",
  "Live schema equals repo (every file of `migration-order.json`)": "the site has no way to a database",
  "Backup": "the site stores nothing, so there is nothing to copy",
  "Timed restore drill": "the site stores nothing, so there is nothing to restore",
  "Account deletion end to end (3 products x 14 languages)": "the page gives our mail address, as today; the form comes with the full version",
  "Scheduled-job heartbeat alarm": "the jobs of the site, mail and deletion, are closed; the others it watches (store readings, renewals) run on GitHub, and the move does not touch them",
  "Mail scheduler on GitHub Actions": "the site sends no mail",
  "Ostinato legal text corrections": "the published texts stay as they are, word for word; corrections come with the next notice",
  "Legal accuracy sign-off": "it stands on the last page of 2.0, which is written after the full version",
  "Competitor watch": "a look once a month, no part of a version",
});
/**
 * Rows of which only a closed part is left. They are left out only while the table says so itself, with exactly these words at the start;
 * with any other words the row is asked like every other one, so a new fault in the part that does move holds the move.
 */
export const FIRST_MOVE_PARTS = Object.freeze({
  "1,000 concurrent users, API p95 500 ms read / 1 s write": {
    words: "open for the forms and the mail run only: YL-039 (",
    why: "every form and the mail run are closed in this version; what the row has read of the pages and the other reads stands in it",
  },
});
const RECEIPTS = ".github/ci/reviewed";
const TABLE = "docs/operations/acceptance-2.0.md";

const point = (state, text) => ({ state, text });
const [OK, OPEN, UNREAD, LATER, LEFT_OUT] = ["ok", "OPEN", "NOT READ", "later", "not asked"];
const gitIn = (root) => (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 1 << 29 });
const yaml = (text) => createRequire(import.meta.url)("../../node_modules/.pnpm/node_modules/yaml").parse(text);

/** Names of the jobs of a workflow, with every shard. `onPullRequest`: main never starts the job, only a pull request does. */
export function jobNames(text) {
  const { name: workflow, jobs } = yaml(text);
  const out = [];
  for (const [id, job] of Object.entries(jobs)) {
    // Only with this condition alone, or joined to others by "and".
    const when = String(job.if ?? "").replace(/^\$\{\{|\}\}$/g, "").replace(/\([^()]*\)/g, "()").trim();
    const onPullRequest = /^github\.event_name == 'pull_request'( &&|$)/.test(when) && !when.includes("||");
    const { include, exclude, ...axes } = job.strategy?.matrix ?? {};
    if (exclude) throw new Error(`${id}: a matrix with "exclude" is not known here`);
    let rows = Object.entries(axes).reduce((all, [key, values]) => all.flatMap((r) => values.map((v) => ({ ...r, [key]: v }))), [{}]);
    // An entry that fits no row makes a job of its own on GitHub.
    if (include && Object.keys(axes).length && include.some((i) => !rows.some((r) => Object.keys(axes).every((k) => !(k in i) || i[k] === r[k])))) throw new Error(`${id}: an "include" that adds a job is not known here`);
    if (include) rows = Object.keys(axes).length ? rows.map((r) => ({ ...r, ...include.find((i) => Object.keys(axes).every((k) => !(k in i) || i[k] === r[k])) })) : include;
    for (const row of rows) {
      const own = String(job.name ?? id);
      const name = own.replace(/\$\{\{\s*matrix\.([\w-]+)\s*\}\}/g, (_all, key) => String(row[key]));
      const shown = own === name && Object.keys(row).length ? `${name} (${Object.values(row).join(", ")})` : name;
      out.push({ id, workflow, name: shown, blocks: job["continue-on-error"] !== true, onPullRequest });
    }
  }
  return out;
}

/** The head of the pull request whose merge is this commit of main: its second parent. Null for every other commit. */
export function mergedHead(root, commit) {
  const git = gitIn(root);
  try {
    if (!git("rev-list", "--first-parent", "refs/remotes/origin/main").split("\n").includes(commit)) return null;
    return git("rev-parse", "--verify", `${commit}^2`).trim();
  } catch { return null; }
}

/**
 * What GitHub said about the gates. `github` null: nothing was given.
 * A check that only a pull request starts reads the title the pull request had when the run began, so on main it says nothing
 * (GitHub calls it skipped there). It does not read the message of the merge itself.
 * For a merge on main it must be green in the newest run of the head that was merged.
 * @param {string | null} [merged]
 */
export function readGates(expected, github, commit, merged = null) {
  if (!github) return [point(UNREAD, `${expected.length} jobs on GitHub (no --github file)`)];
  if (github.commit !== commit || !Array.isArray(github.jobs) || !Array.isArray(github.runs)) return [point(OPEN, "the --github file is about another commit, or has another form")];
  // GitHub cuts a name at 100 characters and ends it with "...": it counts for the one job of the workflow that begins that way.
  const sameName = (workflow, name, got) => got === name || (got.length === 100 && got.endsWith("...") && name.startsWith(got.slice(0, -3))
    && expected.filter((e) => e.workflow === workflow && e.name.startsWith(got.slice(0, -3))).length === 1);
  // The newest run of the workflow counts, also when it made no job or fewer: an older green one does not cover it.
  const newest = (workflow, at) => Math.max(...github.runs.filter((r) => r.workflow === workflow && r.commit === at).map((r) => r.id));
  const out = [];
  for (const { workflow, name, blocks, onPullRequest } of expected) {
    const at = onPullRequest && merged ? merged : commit;
    const run = newest(workflow, at);
    const state = github.runs.find((r) => r.id === run)?.status;
    const label = `${workflow} › ${name}${blocks ? "" : " (does not block a merge)"}${onPullRequest ? ` (runs only on a pull request${at === merged ? `; read at the merged head ${at.slice(0, 8)}` : ""})` : ""}`;
    if (run === -Infinity) { out.push(point(UNREAD, `${label}: no run of ${at === commit ? "this commit" : "that head"} in the file`)); continue; }
    if (state !== "completed") { out.push(point(OPEN, `${label}: the newest run (${run}) is ${state}`)); continue; }
    const attempts = github.jobs.filter((j) => j.commit === at && j.workflow === workflow && j.run === run && sameName(workflow, name, j.name)).sort((a, b) => a.attempt - b.attempt);
    if (!attempts.length) { out.push(point(OPEN, `${label}: not in the newest run (${run})`)); continue; }
    const last = attempts.at(-1);
    const result = last.status === "completed" ? last.conclusion : last.status;
    const before = attempts.slice(0, -1).map((a) => a.conclusion ?? a.status).join(", ");
    out.push(point(result === "success" ? OK : OPEN, `${label}: ${result} in attempt ${last.attempt} of run ${run}${before ? `, before: ${before}` : ""}`));
  }
  if (!Array.isArray(github.required) || !github.required.length) out.push(point(UNREAD, "which checks GitHub itself requires on main"));
  else {
    for (const name of github.required) {
      if (!expected.some((e) => e.name === name)) out.push(point(OPEN, `GitHub requires "${name}", which no job of ${GATES.join(" or ")} makes`));
      else out.push(point(OK, `GitHub requires "${name}"; its result stands above`));
    }
  }
  return out;
}

/** Is the public key named, in the form the signature is checked with? */
export function readKey(signers) {
  const [wrong] = checkSigners(signers);
  return point(wrong ? OPEN : OK, `signing key: ${wrong ? `the list of this commit cannot be signed (${wrong})` : "named"} (${SIGNERS})`);
}

/** Words that take back a "met" or an "after": a row that has one is not counted, whatever stands around it. */
const DOUBT = /\b(open|not|un(?:met|verified|tested|known)|yet|still|wait\w*|pending|part(?:s|ly|ial|ially)?|fail\w*|block\w*|missing|broken|red|except|without|never|none|skip\w*|to ?do|[0-9]+ of [0-9]+)\b(?<!^not)/i;

/**
 * The rows of the acceptance table. Met is only `met` or `met (evidence)`; any word more is for a person, and so is a word of doubt
 * inside the brackets. No list of words is complete, so every met row is shown with its evidence, for a person to read.
 * `readAt(hash)`: may a table that was read at this commit speak for the one asked about? `rows`: how many rows it must have.
 * `leftOut`: rows this version does not ask, with the reason. `parts`: rows it does not ask while they say these words.
 * @param {number} [rows]
 * @param {Readonly<Record<string, string>>} [leftOut]
 * @param {Readonly<Record<string, { words: string, why: string }>>} [parts]
 */
export function readAcceptance(text, readAt, rows, leftOut = {}, parts = {}) {
  const out = [];
  const titles = [];
  let part = "";
  let met = 0;
  for (const line of text.split("\n")) {
    if (line.startsWith("## ")) part = line.slice(3);
    if (!/(?<!\\)\|/.test(line.replace(/`[^`]*`/g, ""))) continue; // no line of a table
    if (!/^\d+\. /.test(part)) { out.push(point(OPEN, `a table row outside the numbered parts: ${line.slice(0, 120)}`)); continue; }
    const cells = line.trim().split(/(?<!\\)\|/).map((c) => c.trim());
    const status = cells[3];
    if (cells.length !== 5 || cells[0] || cells[4]) { out.push(point(OPEN, `${part}: a row could not be read: ${line.slice(0, 120)}`)); continue; }
    if ((cells[1] === "Row" && status === "Status") || cells.slice(1, 4).every((c) => /^:?-+:?$/.test(c))) continue;
    titles.push(cells[1]);
    const words = status.replace(/`[^`]*`|"[^"]*"/g, "");
    const rest = DOUBT.test(words);
    if (!rest && !/\(\s*\)/.test(status) && /^(met|not applicable|not required)( \((?:[^()]|\([^()]*\))*\))?$/.test(status)) { met += 1; out.push(point(OK, `${part} › ${cells[1]}: ${status}`)); }
    // Its words are shown whole, so that nothing new in them is missed; a fault that stops a release stops this one too.
    else if (Object.hasOwn(leftOut, cells[1]) && !/\bP[01]\b/.test(status)) out.push(point(LEFT_OUT, `${part} › ${cells[1]}: ${leftOut[cells[1]]}. In the table: ${status}`));
    else if (Object.hasOwn(parts, cells[1]) && status.startsWith(parts[cells[1]].words) && !/\bP[01]\b/.test(status)) out.push(point(LEFT_OUT, `${part} › ${cells[1]}: ${parts[cells[1]].why}. In the table: ${status}`));
    else out.push(point(!rest && /^after (switch|signature)(:[^;]*| \([^;]*\))?$/.test(status) ? LATER : OPEN, `${part} › ${cells[1]}: ${status.slice(0, 160)}`));
  }
  if (!out.length) return [point(OPEN, "acceptance table: no row could be read")];
  const found = out.length;
  for (const name of [...Object.keys(leftOut), ...Object.keys(parts)]) {
    const times = titles.filter((t) => t === name).length;
    if (times !== 1) out.push(point(OPEN, `"${name}" is left out by name, and the table has it ${times ? `${times} times` : "not"}`));
  }
  if (rows !== undefined && found !== rows) out.unshift(point(OPEN, `acceptance table: ${found} rows, ${rows} expected`));
  const written = /State of this table: written (\S+) against `main` `([0-9a-f]{7,40})`/.exec(text);
  if (!written || !readAt(written[2])) out.unshift(point(OPEN, `acceptance table: its ${met} met rows were read ${written ? `on ${written[1]} at ${written[2]}` : "at an unknown commit"}, not at this one`));
  else out.unshift(point(OK, `acceptance table: ${met} rows met, read at ${written[2]}; nothing but the table has changed since`));
  return out;
}

/** The candidate's conditions in the task table: `| item | repo | open | blocked by | remaining | updated |`. */
export function readItems(text, ids = CONDITIONS) {
  if (text === null) return [point(UNREAD, `the ${ids.length} tasks that must be closed first (no --items file): ${ids.join(", ")}`)];
  if (!/^\| Item \| Repo \| Open \| Blocked by \| Remaining \| Updated \|$/m.test(text)) return [point(OPEN, "the task table has other columns than the known ones, so no row was read")];
  const rows = text.split("\n").map((l) => l.split("|").slice(1).map((c) => c.trim()));
  return ids.map((id) => {
    const [row, second] = rows.filter((c) => c[0] === id);
    if (second) return point(OPEN, `${id}: stands in the task table more than once`);
    if (!row) return point(UNREAD, `${id}: no row in the task table`);
    return row[2] === "-" ? point(OK, `${id}: closed`) : point(OPEN, `${id}: open (${row[2]}), row of ${row[5] ?? "?"}`);
  });
}

/** The tasks that may be open under the last page, each by its name. A closed one is said too, because it then leaves that page. */
export function readNamed(text) {
  if (text === null) return NAMED_OPEN.map((id) => point(UNREAD, `${id}: may stay open under the last page, by name; its state was not given (no --items file)`));
  return readItems(text, NAMED_OPEN).map((p, i) => {
    if (p.state === OK) return point(OK, `${NAMED_OPEN[i]}: closed, so it leaves the last page`);
    return p.state === OPEN && p.text.startsWith(`${NAMED_OPEN[i]}: open (`) ? point(LATER, `${p.text}; NAMED ON THE LAST PAGE AS OPEN`) : p;
  });
}

/** Named exceptions with their end date. The last day itself still counts. */
export function readExceptions(list, today) {
  if (!list.length) return [point(OPEN, "the list of exceptions is empty or could not be read")];
  return list.map((e) => {
    const dated = /^\d{4}-\d{2}-\d{2}$/.test(e.reviewBy ?? "");
    return point(dated && e.reviewBy >= today ? OK : OPEN, `${e.id} ${String(e.subject).slice(0, 110)}: ${dated ? `${e.reviewBy < today ? "ENDED" : "ends"} ${e.reviewBy}` : "no end date"}`);
  });
}

/**
 * From the history of the receipts, newest first: which of them had their hash renewed later than their reason? `log` is
 * `git log --first-parent -m -p --format=commit:%h -- <receipts>`.
 */
export function reasonsLeftBehind(log) {
  const seen = new Map();
  let at = "";
  let file = null;
  let hash = false;
  let reason = false;
  const reasons = new Set(); // a reason written after the hash speaks of it too
  const close = () => {
    if (file && reason) reasons.add(file);
    if (file && hash && !seen.has(file)) seen.set(file, { at, fresh: reasons.has(file) });
    file = null;
    hash = reason = false;
  };
  for (const line of log.split("\n")) {
    if (line.startsWith("commit:")) { close(); at = line.slice(7); }
    else if (line.startsWith("diff --git ")) close();
    else if (line.startsWith("+++ b/")) file = line.slice(6).replace(/\t$/, "");
    else if (/^\+\s+"candidateSha256":/.test(line)) hash = true;
    else if (/^\+\s+"reason":/.test(line)) reason = true;
  }
  close();
  return new Map([...seen].filter(([, v]) => !v.fresh).map(([f, v]) => [f, v.at]));
}

export function readReceipts(root, git = gitIn(root)) {
  const names = readdirSync(path.join(root, RECEIPTS)).filter((f) => f.endsWith(".json")).sort();
  const shallow = git("rev-parse", "--is-shallow-repository").trim() !== "false";
  const behind = shallow ? new Map() : reasonsLeftBehind(git("-c", "core.quotePath=false", "log", "--first-parent", "-m", "-p", "--no-renames", "--no-ext-diff", "--format=commit:%h", "--", RECEIPTS));
  const out = [];
  let good = 0;
  for (const name of names) {
    const receipt = JSON.parse(readFileSync(path.join(root, RECEIPTS, name), "utf8"));
    const file = path.join(root, receipt.path);
    const now = existsSync(file) ? createHash("sha256").update(readFileSync(file)).digest("hex") : null;
    if (receipt.deleted ? now !== null : now !== receipt.candidateSha256) out.push(point(OPEN, `${receipt.path}: the file is newer than its receipt`));
    else if (behind.has(`${RECEIPTS}/${name}`)) out.push(point(OPEN, `${receipt.path}: only the hash was renewed (${behind.get(`${RECEIPTS}/${name}`)}), the reason speaks of an older state`));
    else good += 1;
  }
  if (!names.length) out.push(point(OPEN, "no receipt found"));
  if (shallow) out.push(point(UNREAD, "whether a reason is older than its file: this checkout has no history"));
  out.unshift(point(OK, `${good} of ${names.length} receipts are as new as their file`));
  return out;
}

/** Switches that lie in the code itself. */
export function codeSwitches(files) {
  return Object.entries(files).flatMap(([file, text]) => text.split("\n").flatMap((line, i) => {
    const m = /^export const ([A-Z][A-Z0-9_]+)(?:: boolean)? = (true|false);/.exec(line);
    return m ? [`${m[1]} = ${m[2]} (${file}:${i + 1})`] : [];
  })).sort();
}

/** @param {"full" | "first move"} [kind] */
export function readSwitches(root, sheet, commit, git = gitIn(root), kind = "full") {
  const { red, rows } = checkCandidate(root, sheet, { build: false, commit, kind });
  const { vars } = readProfile(root, "production");
  const out = rows.map((r) => point(r.ok ? OK : OPEN, `${r.place} ${r.name}: ${r.place !== "file" ? r.word : vars[r.name] ?? "not in the file, so off"}`));
  const said = new Set(rows.filter((r) => !r.ok).map((r) => `${r.place} ${r.name}`));
  out.push(...red.filter((r) => ![...said].some((s) => r.startsWith(`${s}: `))).map((r) => point(OPEN, r)));
  if (kind === "first move") out.push(...FIRST_MOVE_NOT_ASKED.map(([what, why]) => point(LEFT_OUT, `${what}: ${why}`)));
  const fixed = productionBuildEnv({}, commit);
  out.push(...Object.keys(fixed).filter((k) => k !== "YULA_BUILD_SHA").map((k) => point(OK, `build ${k}: ${fixed[k]}`)));
  const files = git("ls-files", "src").split("\n").filter((f) => /\.tsx?$/.test(f));
  out.push(...codeSwitches(Object.fromEntries(files.map((f) => [f, readFileSync(path.join(root, f), "utf8")]))).map((s) => point(OK, `code ${s}`)));
  out.push(readKey(path.join(root, SIGNERS)));
  if (sheet === null) out.push(point(LATER, "the settings in the panels were not read here (no --sheet file); they are entered in steps 3 to 5 of the day and read by `cut-over-check.mjs check`"));
  return out;
}

/** @type {(commit: string, merged?: string | null) => string} */
export const ASK = (commit, merged = null) => `# Run in a checkout, signed in to GitHub; only reads. Then: node scripts/ops/last-reading.mjs read ${commit} --github ../github.json
set -euo pipefail
gh api "repos/{owner}/{repo}/rules/branches/main" --jq '[.[] | select(.type == "required_status_checks") | .parameters.required_status_checks[].context]' > ../required.json
for sha in ${[commit, merged].filter(Boolean).join(" ")}; do
  gh api --paginate "repos/{owner}/{repo}/actions/runs?head_sha=$sha&per_page=100" --jq '.workflow_runs[] | {id, workflow: .name, commit: .head_sha, status, conclusion}'
done > ../runs.txt
jq -r .id ../runs.txt | while read -r id; do
  gh api --paginate "repos/{owner}/{repo}/actions/runs/$id/jobs?filter=all&per_page=100" --jq '.jobs[] | {workflow: .workflow_name, name, run: .run_id, attempt: .run_attempt, commit: .head_sha, status, conclusion}'
done > ../jobs.txt
jq -n --arg read "$(date -u +%FT%TZ)" --slurpfile required ../required.json --slurpfile runs ../runs.txt --slurpfile jobs ../jobs.txt '{commit: "${commit}", read: $read, required: $required[0], runs: $runs, jobs: $jobs}' > ../github.json`;

/** The table cannot name the commit it lies in. It names the one it was read at, and only the table may have changed since. */
export function onlyTableSince(root, hash, commit) {
  const git = gitIn(root);
  try {
    git("merge-base", "--is-ancestor", hash, commit);
    return git("diff", "--name-only", "--no-renames", hash, commit).split("\n").filter(Boolean).every((f) => f === TABLE || f === ".github/ci/tree-pin.txt" || f.startsWith(`${RECEIPTS}/`));
  } catch { return false; }
}

/**
 * The whole reading: `[{ title, points }]`.
 * @param {string} root
 * @param {string} commit
 * @param {{ github?: any, items?: string | null, sheet?: string | null, today: string, kind?: "full" | "first move" }} given
 */
export function read(root, commit, { github = null, items = null, sheet = null, today, kind = "full" }) {
  const file = (f) => readFileSync(path.join(root, f), "utf8");
  const { problems, head } = checkSource(root);
  const source = problems.map((p) => point(OPEN, p));
  if (head !== commit) source.unshift(point(OPEN, "source: the checked-out commit is not the one named"));
  const expected = GATES.flatMap((f) => jobNames(file(`.github/workflows/${f}`)));
  return [
    { title: "Commit", points: source.length ? source : [point(OK, `clean, on main, packages of the lockfile`)] },
    { title: `Gates on GitHub${github?.read ? `, read ${github.read}` : ""}`, points: readGates(expected, github, commit, mergedHead(root, commit)) },
    { title: "Conditions: tasks", points: readItems(items) },
    { title: "Open under the last page, by name", points: readNamed(items) },
    { title: "Conditions: acceptance table", points: readAcceptance(file(TABLE), (hash) => onlyTableSince(root, hash, commit), ROWS, ...(kind === "full" ? [] : [FIRST_MOVE_ROWS, FIRST_MOVE_PARTS])) },
    { title: "Switches and their values", points: readSwitches(root, sheet, commit, gitIn(root), kind) },
    { title: "Named exceptions", points: readExceptions(JSON.parse(file("docs/security/components.json")).exceptions ?? [], today) },
    { title: "Review receipts", points: readReceipts(root) },
  ];
}

/** @param {"full" | "first move"} [kind] */
export function verdict(parts, candidate, kind = "full") {
  const count = (state) => parts.flatMap((p) => p.points).filter((p) => p.state === state).length;
  const [open, unread, later, leftOut] = [count(OPEN), count(UNREAD), count(LATER), count(LEFT_OUT)];
  const first = kind === "first move";
  const bad = open || unread || (!first && leftOut); // The full version leaves nothing out.
  const what = candidate ? (first ? "FIRST MOVE" : "CANDIDATE") : `REHEARSAL${first ? " of the first move" : ""}, not the candidate`;
  const after = (first ? ` · ${leftOut} not asked in this version, each with its reason; this says nothing about the full version` : "") + (later ? ` · ${later} for later: after the signature, on the day or after the move` : "");
  return { green: !bad, line: bad ? `${what} · NOT READY · ${open} open, ${unread} not read${after}` : `${what} · NOTHING OPEN${after}` };
}

function main([mode, commit, ...rest]) {
  const usage = () => (console.error("usage: node scripts/ops/last-reading.mjs ask <40 characters> | read <40 characters> [--github <file>] [--items <file>] [--sheet <file>] [--candidate] [--first-move]"), 2);
  if (!/^[0-9a-f]{40}$/.test(commit ?? "")) return usage();
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  if (mode === "ask" && !rest.length) return console.log(ASK(commit, mergedHead(root, commit))), 0;
  if (mode !== "read") return usage();
  const given = {};
  while (rest.length) {
    const key = rest.shift();
    if (key === "--candidate") given.candidate = true;
    else if (key === "--first-move" && !given.kind) given.kind = "first move";
    else if (["--github", "--items", "--sheet"].includes(key) && existsSync(rest[0] ?? "") && !(key.slice(2) in given)) given[key.slice(2)] = readFileSync(rest.shift(), "utf8");
    else return usage();
  }
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Istanbul", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  let github = null;
  try { if (given.github !== undefined) github = JSON.parse(given.github); } catch { github = { commit: null }; }
  const parts = read(root, commit, { github, items: given.items ?? null, sheet: given.sheet ?? null, today, kind: given.kind });
  const { green, line } = verdict(parts, given.candidate, given.kind);
  console.log(`# Reading of ${commit}, ${today}\n\n${line}`);
  for (const { title, points } of parts) {
    console.log(`\n## ${title}\n`);
    for (const p of points) console.log(`- ${p.state.padEnd(9)} ${p.text}`);
  }
  return green ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) process.exitCode = main(process.argv.slice(2));
