/**
 * YL-045: everything that starts by itself (timer, push, hook, by hand) and what happens to it on the day of the move.
 * The scan reads the checkout; a trigger that is not in TRIGGERS is red, so a new one cannot appear unnoticed, and a
 * row without its trigger is red too. Not seen: a `setTimeout` that starts itself again, and what lies in no file. Explained in docs/operations/cut-over.md, section "Old triggers".
 *
 * after   what it does once the domain has moved: keeps | opens | off
 * off     how it is stopped · seen: how that is read back · back: how it starts again
 * Steps are those of cut-over.md. Prepared only: nothing here changes anything.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

const t = (id, after, what, more) => Object.freeze({ id, after, what, ...more });
const CHECKS_ONLY = { off: "not needed: it reads the code and publishes nothing", seen: "-", back: "-" };
const BY_HAND = { off: "not needed: starts only when a person presses the button, and stops without its access", seen: "its last run in the Actions list", back: "-" };
const ALARM = { off: "disable it in that repository", seen: "no new run there", back: "enable it there" };

/** `soon`: comes with a change that is not in every checkout yet; its file may still be missing. */
export const TRIGGERS = Object.freeze([
  t("netlify/functions/mail-drain.ts · timer 0 * * * *", "off", "old mail timer, hourly; calls `/api/mail` at the main address of the old site, which is the new site after the move", {
    off: "step 3: the new site gets a NEW `MAIL_CRON_SECRET`, so a call from the old host is refused; the forms of the old site stay off, so it does not call at all. No build of the old site",
    seen: "its log says `skipped (LEADS_ENABLED is not 1`; the new site shows no refused call to `/api/mail`",
    back: "only with the domain back on the old host AND its forms open; until then nothing to do",
  }),
  t("netlify/functions/purge-daily.ts · timer 0 1 * * *", "off", "old deletion timer, daily; calls `/api/purge` the same way", {
    off: "step 3: read that its switch is not on at the old host; the new site holds neither `CRON_SECRET` nor the switch, so it would refuse",
    seen: "its log says `skipped: purge disabled`; `/api/purge` of the new site answers 401",
    back: "never at the old host; `workers/purge` takes its place",
  }),
  t("netlify.toml · build of the old site", "off", "a push to main starts a build at the old host; the rule in `.github/netlify/ignore-build.sh` lets only a `release:` line or tag through", {
    off: "step 3: stop the builds at the old host (build settings, stop builds). The published version stays reachable",
    seen: "the next push to main makes no new entry in its list of deploys",
    back: "start the builds again in the same place",
  }),
  t("workers/mail-trigger/wrangler.jsonc · timer */5 * * * *", "opens", "new mail timer, every 5 minutes; closed until its variables are set", {
    off: "set its `LEADS_ENABLED` to `0`", seen: "its log says `skipped: leads_closed`", back: "step 8: address first, then `LEADS_ENABLED`=`1`",
  }),
  t("workers/purge/wrangler.jsonc · timer 0 1 * * *", "keeps", "new deletion timer, daily; deployed closed and deletes nothing until the founder's word", {
    off: "is off: its `YULA_PURGE_ENABLED` is not set; set it to `0` if it ever was", seen: "its log says `purge skipped: purge disabled`", back: "the founder's word only, by `docs/operations/purge-timer.md`",
  }),
  t(".github/workflows/mail-drain.yml · timer 17 */6 * * *", "opens", "backup of the new mail timer, every 6 hours; does nothing until its three values exist", {
    off: "delete the variable `YULA_LEADS_ENABLED`; do not disable the workflow, the watcher below would turn red", seen: "a run by hand ends with `skipped`", back: "step 8: the variable `YULA_LEADS_ENABLED`=`1`",
  }),
  t(".github/workflows/mail-drain.yml · by workflow_dispatch", "opens", "the same run, by hand", BY_HAND),
  t(".github/workflows/job-heartbeat.yml · timer 40 */3 * * *", "keeps", "watches that the backup mail timer still runs; it calls GitHub only", {
    off: "disable the workflow in the Actions list", seen: "no new run after 3 hours", back: "enable it there",
  }),
  t(".github/workflows/job-heartbeat.yml · by workflow_dispatch", "keeps", "the same run, by hand", BY_HAND),
  t(".github/workflows/job-heartbeat.yml · prepared timer 7,22,37,52 * * * *", "keeps", "the same watcher every 15 minutes, for the alarm about late mail; written down but not active", {
    off: "is off: the line is a comment", seen: "the Actions list shows a run every 3 hours only", back: "own step with its own go, `docs/operations/job-alarms.md`",
  }),
  t(".github/workflows/db-backup.yml · prepared timer 17 */6 * * *", "keeps", "encrypted backup every 6 hours, written down but not active", {
    off: "is off: the lines are a comment", seen: "the Actions list shows only runs by hand", back: "own step with its own go",
  }),
  t(".github/workflows/db-backup.yml · by workflow_dispatch", "keeps", "backup by hand", BY_HAND),
  t(".github/workflows/backup-age.yml · prepared timer 47 * * * *", "keeps", "hourly look at the age of the newest encrypted copy, written down but not active", {
    off: "is off: the lines are a comment", seen: "the Actions list shows only runs by hand", back: "own step with its own go",
  }),
  t(".github/workflows/backup-age.yml · by workflow_dispatch", "keeps", "looks how old the newest encrypted copy is; needs the target's read access", BY_HAND),
  t(".github/workflows/backup-proof.yml · on pull_request", "keeps", "proof of the encrypted copy with made-up data on the runner itself", CHECKS_ONLY),
  t(".github/workflows/backup-proof.yml · by workflow_dispatch", "keeps", "the same proof, by hand", BY_HAND),
  t(".github/workflows/purge-count.yml · by workflow_dispatch", "keeps", "says per table whether what is due can be counted, without a number; deletes nothing", BY_HAND),
  t(".github/workflows/purge-db.yml · by workflow_dispatch", "keeps", "deletion by hand, the reserve of the new deletion timer; the founder's word for each run", BY_HAND),
  t(".github/workflows/record-dates.yml · timer 27 5 * * *", "keeps", "daily look at the last days of our own records; asks no store", {
    off: "goes out with the change that puts the timer of the store readback on; do not disable the workflow, the watcher above would turn red", seen: "the workflow is gone from the Actions list", back: "put the file back",
  }),
  t(".github/workflows/record-dates.yml · by workflow_dispatch", "keeps", "the same look, by hand", BY_HAND),
  t(".github/workflows/store-readback.yml · prepared timer 17 4 * * *", "keeps", "daily look at the store pages, written down but not active", {
    off: "is off: the lines are a comment", seen: "the Actions list shows only runs by hand", back: "own step with its own go",
  }),
  t(".github/workflows/store-readback.yml · by workflow_dispatch", "keeps", "reads the store pages", BY_HAND),
  t(".github/workflows/renewal-watch.yml · timer 25 5 * * *", "keeps", "daily look whether security.txt is renewed in time; reads one file, calls nothing", {
    off: "a change that takes the file and its lines in the watchers out; do not disable the workflow, the watcher above would turn red", seen: "the workflow is gone from the Actions list", back: "put the file back",
  }),
  t(".github/workflows/renewal-watch.yml · by workflow_dispatch", "keeps", "the same look, by hand", BY_HAND),
  t(".github/workflows/speed-compare.yml · by workflow_dispatch", "keeps", "measures the speed of two commits on the runner itself; calls no address of ours", BY_HAND),
  t(".github/workflows/clean-builds.yml · by workflow_dispatch", "keeps", "builds one commit twice on the runners and compares the two outputs; publishes nothing", BY_HAND),
  t(".github/workflows/clean-builds.yml · on pull_request", "keeps", "the same, when one of its own files changes", CHECKS_ONLY),
  t(".github/workflows/proof-run.yml · by workflow_dispatch", "keeps", "builds one commit on the runner and proves the output there, also a made-up candidate with the forms on; publishes nothing", BY_HAND),
  t(".github/workflows/load-scenarios.yml · by workflow_dispatch", "keeps", "load test of a site started on the runner itself, cut off from the network", BY_HAND),
  t(".github/workflows/opening-rehearsal.yml · on pull_request", "keeps", "rehearsal of the opening on the runner itself, for a change of its own files only", CHECKS_ONLY),
  t(".github/workflows/opening-rehearsal.yml · by workflow_dispatch", "keeps", "rehearsal of the opening with made-up people on the runner itself, cut off from the network", BY_HAND),
  t(".github/workflows/ci.yml · on pull_request", "keeps", "checks of a change", CHECKS_ONLY),
  t(".github/workflows/ci.yml · on push", "keeps", "checks of main", CHECKS_ONLY),
  // Templates for the separate private alarm repository; they start nothing from here.
  t("scripts/ops/alarm-repository/watch.yml · timer 10 */3 * * *", "opens", "second watcher, in its own repository", { soon: "YL-077", ...ALARM }),
  t("scripts/ops/alarm-repository/watch.yml · by workflow_dispatch", "opens", "the same run, by hand", { soon: "YL-077", ...ALARM }),
  t("scripts/ops/alarm-repository/relay.yml · on issues", "opens", "tells the responsible person, in its own repository", { soon: "YL-077", ...ALARM }),
]);

/** Outside the repository: no test can see them, a person reads them on the day. */
export const OUTSIDE = Object.freeze([
  { name: "old host: connection to the repository and build hooks", after: "off", off: "step 3, with the builds: stop builds; delete no hook, note its name", seen: "no new deploy after the next push", back: "start builds" },
  { name: "old host: timers of the version that is published", after: "off", off: "step 3: the published version keeps its own timers whatever the repository says; see the first two rows", seen: "the function log of the old host", back: "see the first two rows" },
  { name: "preview Worker: automatic build of the preview branch", after: "keeps", off: "not needed: it may only write to the preview Worker (step 2 proves it)", seen: "the version of the site Worker does not change", back: "-" },
  { name: "site Worker: connection to the repository", after: "off", off: "never connect one; step 2 reads that there is none", seen: "the build settings of the Worker are empty", back: "-" },
  { name: "mail provider: messages about deliveries (webhook)", after: "off", off: "step 2 reads that none is set, or that it does not point to the old host", seen: "the settings page of the provider", back: "own step with its own go" },
  { name: "watcher of the public addresses (separate repository)", after: "keeps", off: "not needed: reads public addresses, so it follows the move", seen: "every address up", back: "-" },
  { name: "Links page: its own host and builds", after: "keeps", off: "own row of the roadmap (YL-047); moves before the site", seen: "its own read-back", back: "its own way back" },
]);

const SKIP = new Set(["node_modules", ".git", ".next", ".open-next", ".wrangler", "dist", "test-results", "playwright-report", "coverage"]);
function walk(root, dir = "") {
  return readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) => {
    const file = dir ? `${dir}/${e.name}` : e.name;
    if (e.isDirectory()) return SKIP.has(e.name) ? [] : walk(root, file);
    return e.isFile() ? [file] : [];
  });
}

const blank = (c) => c.replace(/[^\n]/g, " ");
const lineOf = (text, index) => text.slice(0, index).split("\n").length;
const CRON = /["']?\bcron["']?[ \t]*:[ \t]*(?:"([^"]+)"|'([^']+)'|([^\s"'][^"'#}\]]*)|(?=$|[#"'}\]]))/g;

/** Every trigger of the checkout: `{ id, file, line }`. */
export function findTriggers(root) {
  const out = [];
  for (const file of walk(root)) {
    const add = (line, text) => out.push({ id: `${file} · ${text}`, file, line });
    const text = () => readFileSync(path.join(root, file), "utf8");
    if (/(^|\/)(dependabot\.ya?ml|renovate\.json5?|\.renovaterc(\.json)?)$/.test(file)) add(1, "timer of the package updates");
    else if (/\.sql$/.test(file)) {
      const active = text().replace(/\/\*[\s\S]*?\*\//g, blank).replace(/--.*$/gm, "");
      for (const m of active.matchAll(/\bcron\s*\.\s*"?schedule|\bpg_cron\b/gi)) add(lineOf(active, m.index), "timer inside the database");
    } else if (/\.ya?ml$/.test(file) && file !== "pnpm-lock.yaml") yamlTriggers(text().split("\n"), add);
    else if (/(^|\/)wrangler[^/]*\.(jsonc?|toml)$/.test(file)) workerTriggers(file, text(), add);
    else if (/(^|\/)(netlify\.toml|vercel\.json)$/.test(file)) {
      add(1, "build of the old site");
      for (const m of text().matchAll(/["']?(schedule|crons)["']?\s*[:=]\s*["'[]/g)) add(lineOf(text(), m.index), `timer in ${m[1]}`);
    } else if (/^netlify\/(edge-)?functions\/|^(netlify|src|workers|scripts)\/.*\.[cm]?[jt]sx?$/.test(file) && !file.startsWith("scripts/ops/cut-over")) codeTriggers(file, text(), add);
  }
  return out;
}

function workerTriggers(file, text, add) {
  const other = ["queues", "email", "tail_consumers", "workflows", "durable_objects"];
  if (file.endsWith(".toml")) {
    const active = text.split("\n").map((l) => l.replace(/^\s*#.*$/, "").replace(/\s#[^"']*$/, "")).join("\n");
    for (const m of active.matchAll(/\bcrons\b["']?\s*=\s*(?:\[([^\]]*)\])?/g)) {
      const crons = [...(m[1] ?? "").matchAll(/["']([^"']+)["']/g)];
      for (const c of crons) add(lineOf(active, m.index), `timer ${c[1]}`);
      if (!crons.length) add(lineOf(active, m.index), "timer that could not be read");
    }
    for (const m of active.matchAll(new RegExp(`^\\s*(?:\\[\\[?[^\\]]*)?\\b(${other.join("|")})\\b`, "gm"))) add(lineOf(active, m.index), `on ${m[1]}`);
    return;
  }
  const { config, error } = ts.parseConfigFileTextToJson(file, text);
  if (error || !config) return void add(1, "Worker file that could not be read");
  const at = (name) => lineOf(text, Math.max(0, text.search(new RegExp(`^[^/\\n]*"${name}"`, "m"))));
  // Also below `env`, where another profile of the same Worker would lie.
  const visit = (part) => {
    for (const [key, value] of Object.entries(part ?? {})) {
      if (key === "crons") for (const cron of [value].flat()) add(at(key), `timer ${cron}`);
      else if (other.includes(key)) add(at(key), `on ${key}`);
      else if (value && typeof value === "object") visit(value);
    }
  };
  visit(config);
}

function codeTriggers(file, text, add) {
  const active = text.replace(/\/\*[\s\S]*?\*\//g, blank).replace(/(^|\s)\/\/.*$/gm, "$1");
  const timers = [...active.matchAll(/\bschedule\s*[:(]\s*["'`]([^"'`]+)["'`]/g)];
  for (const m of timers) add(lineOf(active, m.index), `timer ${m[1]}`);
  if (/^netlify\/(functions|edge-functions)\//.test(file) && !timers.length) add(1, "function without a timer that could be read");
  const own = /\b(setInterval|setAlarm)\s*\(/.exec(active);
  if (own && /^(src\/(server|lib|app\/api|middleware|instrumentation)|workers\/)/.test(file)) add(lineOf(active, own.index), "timer inside the server");
}

function yamlTriggers(lines, add) {
  const event = (line, name) => {
    if (!["schedule", "cron"].includes(name)) add(line, /^workflow_(dispatch|call)$/.test(name) ? `by ${name}` : `on ${name}`);
  };
  let indent = null; // of the entries below `on:`; null outside that block, 0 before its first entry
  lines.forEach((raw, i) => {
    const comment = /^\s*#/.test(raw);
    // Every spelling, also `- { cron: "..." }`. A commented line is a timer somebody prepared.
    for (const m of (comment ? raw.replace(/^\s*#/, "") : raw).matchAll(CRON)) {
      const cron = (m[1] ?? m[2] ?? m[3] ?? "").trim();
      const good = /^[\d*/,\-A-Za-z ]+$/.test(cron) && cron.split(/\s+/).length === 5;
      if (good) add(i + 1, `${comment ? "prepared " : ""}timer ${cron}`);
      else if (!comment) add(i + 1, "timer that could not be read");
    }
    if (comment || !raw.trim()) return;
    const top = /^["']?on["']?\s*:(.*)$/.exec(raw);
    if (top) {
      let inline = top[1].replace(/#.*$/, "");
      // A list in brackets may go on in the next lines.
      for (let j = i + 1; /[[{]/.test(inline) && (inline.match(/[[{]/g).length > (inline.match(/[\]}]/g) ?? []).length) && j < lines.length; j += 1) inline += ` ${lines[j].replace(/#.*$/, "")}`;
      for (const name of inline.match(/[a-z_]+/g) ?? []) event(i + 1, name);
      indent = inline.trim() ? null : 0;
    } else if (/^[^\s-]/.test(raw)) indent = null;
    else if (indent !== null) {
      const own = raw.length - raw.trimStart().length;
      if (indent === 0) indent = own || 1;
      const name = /^\s*(?:-\s*)?["']?([a-z_]+)/.exec(raw);
      if (name && (own || 1) === indent) event(i + 1, name[1]);
      else if (!name && (own || 1) <= indent) add(i + 1, "event that could not be read");
    }
  });
}

export function triggerProblems(root) {
  const found = new Set(findTriggers(root).map((f) => f.id));
  const listed = new Set(TRIGGERS.map((r) => r.id));
  const waiting = new Set(TRIGGERS.filter((r) => r.soon && !existsSync(path.join(root, r.id.split(" · ")[0]))).map((r) => r.id));
  return [
    ...[...found].filter((id) => !listed.has(id)).map((id) => `trigger: ${id} is not on the list (scripts/ops/cut-over-triggers.mjs)`),
    ...[...listed].filter((id) => !found.has(id) && !waiting.has(id)).map((id) => `trigger: ${id} is on the list but not in the checkout`),
  ];
}

/** The list as a Markdown table with today's line numbers. */
export function triggerTable(root) {
  const at = new Map(findTriggers(root).map((f) => [f.id, `${f.file}:${f.line}`]));
  const inside = TRIGGERS.filter((r) => at.has(r.id)).map((r) => [`\`${at.get(r.id)}\` ${r.id.split(" · ")[1]}`, r.what, r.after, r.off, r.seen, r.back]);
  const outside = OUTSIDE.map((r) => [r.name, "outside the repository", r.after, r.off, r.seen, r.back]);
  return ["| Where | What it does | After the move | Off | Seen | Back on |", "|---|---|---|---|---|---|", ...[...inside, ...outside].map((r) => `| ${r.join(" | ")} |`)].join("\n");
}
