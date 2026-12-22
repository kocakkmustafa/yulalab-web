#!/usr/bin/env node
/**
 * YL-045: is this candidate the one the day needs? Reads names and states only, compares them with ONE list
 * (cut-over-list.mjs) and says GREEN or RED. No network, no account, nothing is changed. docs/operations/cut-over.md
 *
 *   node scripts/ops/cut-over-check.mjs sheet                          empty sheet for what only the panels know
 *   node scripts/ops/cut-over-check.mjs check <sheet> [--settings-only]
 *   node scripts/ops/cut-over-check.mjs lines                          the settings for the reviewed production file
 *   node scripts/ops/cut-over-check.mjs env                            the same as NAME=value, with the 3D opening (test build)
 *   node scripts/ops/cut-over-check.mjs triggers                       every timer and trigger, with file and line
 *
 * Exit 0 green, 1 red, 2 wrong use. It never prints a value, also not a wrong one: a secret pasted into the sheet by
 * mistake is reported by its line number.
 */
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import { CANDIDATE_VARS, checkArtifact, checkConfig, checkSource, PROFILES, productionBuildEnv, readProfile } from "../cloudflare-profile.mjs";
import { FOR_A_PERSON, MOMENTS, NOT_A_SETTING, SETTINGS, SHEET_PLACES, WORDS } from "./cut-over-list.mjs";
import { triggerProblems, triggerTable } from "./cut-over-triggers.mjs";

const OLD_HOST = /netlify/i;
const read = (root, file) => (existsSync(path.join(root, file)) ? readFileSync(path.join(root, file), "utf8") : null);
const filesIn = (root, dir, keep) => (existsSync(path.join(root, dir))
  ? readdirSync(path.join(root, dir), { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
    .map((e) => path.relative(root, path.join(e.parentPath, e.name))).filter((f) => keep.test(f)).sort()
  : []);

/** The known name closest to a misspelled one, or null. */
export function nearest(name, known) {
  const distance = (a, b) => {
    let last = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const next = [i];
      for (let j = 1; j <= b.length; j++) next[j] = Math.min(next[j - 1] + 1, last[j] + 1, last[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      last = next;
    }
    return last[b.length];
  };
  const upper = String(name).toUpperCase().slice(0, 80);
  const best = known.map((k) => [distance(upper, k), k]).sort((a, b) => a[0] - b[0])[0];
  return best && best[0] <= 4 ? best[1] : null;
}

/** JSON text as nested maps with line numbers. JSON.parse would keep the last of two equal names and hide the other. */
function readTree(text) {
  const file = ts.parseJsonText("sheet.json", text);
  const top = file.statements[0]?.expression;
  if (file.parseDiagnostics.length || !top || !ts.isObjectLiteralExpression(top)) return null;
  const line = (node) => file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
  const walk = (node) => node.properties.map((p) => ({
    name: ts.isStringLiteral(p.name) ? p.name.text : "",
    line: line(p),
    value: ts.isStringLiteral(p.initializer) ? p.initializer.text : null,
    children: ts.isObjectLiteralExpression(p.initializer) ? walk(p.initializer) : null,
  }));
  return walk(top);
}

/** Text of a constant in a TypeScript file, or of one property of it. `undefined`: not found, or not a plain value. */
export function constant(source, name, property) {
  if (source === null) return undefined;
  const file = ts.createSourceFile("x.ts", source, ts.ScriptTarget.Latest, true);
  const plain = (node) => {
    if (!node) return undefined;
    if (ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isParenthesizedExpression(node)) return plain(node.expression);
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
    return { [ts.SyntaxKind.TrueKeyword]: true, [ts.SyntaxKind.FalseKeyword]: false, [ts.SyntaxKind.NullKeyword]: null }[node.kind];
  };
  const object = (node) => {
    if (!node) return undefined;
    if (ts.isObjectLiteralExpression(node)) return node;
    if (ts.isCallExpression(node)) return object(node.arguments[0]);
    return ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isParenthesizedExpression(node) ? object(node.expression) : undefined;
  };
  for (const statement of file.statements.filter(ts.isVariableStatement)) {
    const found = statement.declarationList.declarations.find((d) => d.name.getText(file) === name);
    if (!found) continue;
    if (!property) return plain(found.initializer);
    const p = object(found.initializer)?.properties.find((q) => ts.isPropertyAssignment(q) && q.name.getText(file).replace(/["']/g, "") === property);
    return p ? plain(p.initializer) : undefined;
  }
  return undefined;
}

const SETTING_PREFIX = /^(YULA|MAIL|SENDGRID|ALTCHA|DATA_REQUEST|ATTRIBUTION|LEADS|STUDIO|STAFF|EVENTS|ERROR_REPORTS|REQUEST_GATE|CRON|NEXT_PUBLIC)_/;
const withoutComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");

/** Names of settings the candidate really reads, per place. A name built from pieces at run time is not seen. */
export function namesRead(root) {
  const find = (files) => {
    const names = new Set();
    for (const f of files) {
      const text = withoutComments(read(root, f) ?? "");
      for (const m of text.matchAll(/\benv(?:\.|\?\.|\[["'`])([A-Z][A-Z0-9_]+)/g)) names.add(m[1]);
      for (const m of text.matchAll(/["'`]([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)["'`]/g)) if (SETTING_PREFIX.test(m[1])) names.add(m[1]);
    }
    return names;
  };
  const github = new Set();
  for (const f of filesIn(root, ".github/workflows", /\.ya?ml$/)) {
    const text = (read(root, f) ?? "").replace(/^\s*#.*$/gm, "");
    for (const m of text.matchAll(/\b(?:secrets|vars)(?:\.|\[["'])([A-Za-z_][A-Za-z0-9_]*)/g)) github.add(m[1]);
  }
  return {
    site: find([...filesIn(root, "src", /\.(ts|tsx|mjs|js)$/).filter((f) => !/\.(test|spec)\./.test(f)), "next.config.mjs"]),
    trigger: find(filesIn(root, "workers/mail-trigger", /\.ts$/)),
    purge: find(filesIn(root, "workers/purge", /\.ts$/)),
    github,
  };
}

/** Public words that name the old host: messages and every text of a page, its parts and its data. Comments do not count. */
export function oldHostNamed(root) {
  const out = [];
  for (const f of filesIn(root, "messages", /\.json$/)) {
    read(root, f).split("\n").forEach((line, i) => { if (OLD_HOST.test(line)) out.push(`${f}:${i + 1}`); });
  }
  for (const dir of ["src/app", "src/components", "src/data", "src/content", "src/lib"]) {
    for (const f of filesIn(root, dir, /\.(ts|tsx|json|md|mdx)$/)) {
      const text = read(root, f);
      if (!OLD_HOST.test(text)) continue;
      const file = ts.createSourceFile(f, text, ts.ScriptTarget.Latest, true, f.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
      const visit = (node) => {
        const words = ts.isStringLiteralLike(node) || ts.isJsxText(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node);
        if (words && OLD_HOST.test(node.text)) out.push(`${f}:${file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1}`);
        ts.forEachChild(node, visit);
      };
      if (/\.(json|mdx?)$/.test(f)) out.push(f);
      else visit(file);
    }
  }
  return out;
}

/** The old host's daily deletion timer ends with the move, so another must stand ready: daily, and not reachable from outside. */
export function deletionTimer(root) {
  const file = "workers/purge/wrangler.jsonc";
  const text = read(root, file);
  if (text === null || read(root, "workers/purge/src/index.ts") === null) return ["deletion timer: MISSING, no published period would be kept after the move"];
  let config;
  try { config = JSON.parse(text.replace(/^\s*\/\/.*$/gm, "")); } catch { return [`deletion timer: ${file} could not be read`]; }
  const out = [];
  const crons = config.triggers?.crons;
  if (crons?.length !== 1 || !/^\d+ \d+ \* \* \*$/.test(crons[0])) out.push("deletion timer: MISSING, it does not run once a day");
  if (config.workers_dev !== false || config.preview_urls !== false || config.route || config.routes || config.env) out.push("deletion timer: it could be reached from outside");
  if (config.vars) out.push("deletion timer: a value lies in its file; its switch belongs to the founder");
  if (!config.keep_vars) out.push("deletion timer: a deploy would drop its switch");
  return out;
}

/** Pages that must hold a form when the forms are on, one language with and one without a prefix. */
const FORM_PAGES = ["contact", "consulting", "studio", "delete-account/lifeos", "delete-account/motion"].flatMap((p) => [`tr/${p}`, `en/${p}`]);

/** Every ready-made page of a finished build: `address -> html`. */
export function builtPages(root) {
  const pages = new Map();
  for (const f of filesIn(root, ".open-next/assets", /\.html$/)) pages.set(f.replace(/^\.open-next\/assets\/|\.html$/g, ""), read(root, f));
  for (const f of filesIn(root, ".open-next/cache", /\/\$\/.*\.cache$/)) {
    let html;
    try { html = JSON.parse(read(root, f)).html; } catch { html = undefined; }
    if (typeof html === "string") pages.set(f.replace(/^.*\/\$\/|\.cache$/g, ""), html);
  }
  return pages;
}

/** What is wrong with the finished build, compared with the settings it should have been made with. */
export function checkBuild(root) {
  const source = checkSource(root);
  const out = [...source.problems, ...checkArtifact("production", root, source.head)];
  const pages = builtPages(root);
  for (const page of FORM_PAGES) {
    if (!pages.has(page)) out.push(`build: page ${page} not found`);
    else if (!/<form[\s>]/.test(pages.get(page))) out.push(`build: page ${page} was made without its form`);
  }
  const named = [...pages].filter(([, html]) => OLD_HOST.test(html)).map(([page]) => page);
  if (named.length) out.push(`build: ${named.length} page(s) name the old host, first ${named.slice(0, 3).join(", ")}`);
  return out;
}

const wanted = (row, moment) => (typeof row.day === "string" ? row.day : row.day[moment]);

/** The code reads each switch exactly: `true` is not "on" for a switch that expects `1`. */
const switchWord = (name, value) => {
  const [off, on] = name === "STUDIO_ENABLED" ? ["false", "true"] : ["0", "1"];
  return value === on ? "on" : value === off ? "off" : "unreadable";
};

/** Rows this candidate has to answer: a row that comes with a later change counts once the code reads the name. */
export function rowsFor(names) {
  const reads = (row) => names[["trigger", "purge", "github"].includes(row.place) ? row.place : "site"].has(row.name);
  return SETTINGS.filter((row) => !row.soon || reads(row));
}

/** The operator's sheet: `{ states, problems }`. Unknown words and names are reported by line, never repeated. */
export function readSheet(text, rows) {
  const problems = [];
  const states = new Map();
  const tree = readTree(text);
  if (!tree) return { states, moment: null, problems: ["sheet: not a JSON object"] };
  const seen = new Set();
  const once = (key, line) => {
    if (seen.has(key)) problems.push(`sheet line ${line}: written twice`);
    seen.add(key);
  };
  let moment = null;
  for (const part of tree) {
    once(part.name, part.line);
    if (part.name === "moment") {
      if (MOMENTS.includes(part.value)) moment = part.value;
      continue;
    }
    if (!SHEET_PLACES.includes(part.name) || !part.children) {
      problems.push(`sheet line ${part.line}: unknown part`);
      continue;
    }
    const known = rows.filter((r) => r.place === part.name);
    for (const entry of part.children) {
      once(`${part.name} ${entry.name}`, entry.line);
      const row = known.find((r) => r.name === entry.name);
      if (!row) {
        const near = nearest(entry.name, known.map((r) => r.name));
        problems.push(`sheet line ${entry.line}: unknown name under "${part.name}"${near ? `; close to ${near}` : ""}`);
      } else if (!WORDS[row.kind].includes(entry.value)) {
        problems.push(`sheet line ${entry.line}: ${part.name} ${row.name} must be one of ${WORDS[row.kind].join(", ")}`);
      } else states.set(`${part.name} ${row.name}`, entry.value);
    }
  }
  if (!moment) problems.push(`sheet: "moment" must be one of ${MOMENTS.join(", ")}`);
  return { states, moment, problems };
}

/** Combinations that must never be. Said on top of the row that is off, and also when a row of the list was changed. */
export function contradictions(is) {
  const out = [];
  const forms = ["LEADS_ENABLED", "STUDIO_ENABLED"].filter((k) => is.on(k));
  const say = (when, text) => { if (when) out.push(`contradiction: ${text}`); };
  say(forms.length && !is.notice, `${forms.join(" and ")} on without the privacy notice`);
  for (const k of ["ALTCHA_ENABLED", "REQUEST_GATE_ENABLED", "NEXT_PUBLIC_ATTRIBUTION_ENABLED", "EVENTS_V2_ENABLED", "NEXT_PUBLIC_FIELD_SPEED_ENABLED"]) {
    say(is.on(k) && !is.notice, `${k} on without the privacy notice`);
  }
  for (const k of ["ALTCHA_ENABLED", "REQUEST_GATE_ENABLED"]) say(forms.length && !is.on(k), `forms on without ${k}`);
  say(is.on("STUDIO_ENABLED") && !is.on("LEADS_ENABLED"), "studio form on while the route that takes its message is closed");
  say(is.on("ALTCHA_ENABLED") && is.state("site ALTCHA_HMAC_KEY") !== "there", "check against robots on without its key: every form answers with an error");
  const mail = is.state("site SENDGRID_API_KEY") === "there";
  say(mail && !is.senderName, "mail on without the sender name the code expects: no mail leaves");
  say(forms.length && !mail, "forms on without mail: nobody gets the link of a data request");
  say(is.on("YULA_PURGE_ENABLED"), "automatic deletion on");
  say(["CRON_SECRET", "YULA_PURGE_DATABASE_URL"].some((k) => is.state(`site ${k}`) === "there"), "the site Worker holds an access that can delete");
  say(is.state("purge YULA_PURGE_ENABLED") === "on", "the deletion timer is open without the founder's word");
  say(is.state("old YULA_PURGE_ENABLED") === "on", "automatic deletion on at the old host");
  const timers = [["trigger LEADS_ENABLED", "the mail timer"], ["github YULA_LEADS_ENABLED", "the backup mail timer"]];
  for (const [key, name] of timers) {
    say(is.state(key) === "on" && is.moment === "before", `${name} is open before the move: it would call the old host`);
    say(is.state(key) === "on" && !is.on("LEADS_ENABLED"), `${name} is open while the forms are closed`);
  }
  say(is.state("old MAIL_CRON_SECRET") === "same", "the old host can start mail runs on the new site: two timers");
  return out;
}

/**
 * The whole verdict: `{ red: [...], rows: [...] }`. `build: false` leaves the finished build out; the caller must say so.
 */
export function checkCandidate(root, sheetText, { build = true } = {}) {
  const red = [];
  const names = namesRead(root);
  const rows = rowsFor(names);
  const known = (place) => new Set([...SETTINGS.filter((r) => (place === "site" ? ["site", "file"] : [place]).includes(r.place)).map((r) => r.name), ...NOT_A_SETTING]);
  for (const place of ["site", "trigger", "purge", "github"]) {
    for (const name of [...names[place]].filter((n) => !known(place).has(n)).sort()) red.push(`list: the ${place} code reads ${name}, which is not on the list`);
  }
  if (!names.site.size || !names.trigger.size || !names.github.size) red.push("source: no settings found in the code; is this the checkout of the candidate?");

  const profile = readProfile(root, "production");
  red.push(...checkConfig("production", profile));
  const vars = profile.vars ?? {};
  const varLines = (read(root, PROFILES.production.file) ?? "").split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n");
  const fileRows = rows.filter((r) => r.place === "file");
  for (const name of Object.keys(vars)) {
    if (varLines.split(`"${name}"`).length > 2) red.push(`${PROFILES.production.file}: ${name} is written twice`);
    if (!fileRows.some((r) => r.name === name) && !NOT_A_SETTING.includes(name)) {
      const near = nearest(name, fileRows.map((r) => r.name));
      red.push(`${PROFILES.production.file}: a name that is not on the list${near ? `; close to ${near}` : ""}`);
    }
  }
  const sheet = readSheet(sheetText, rows);
  red.push(...sheet.problems);

  const shown = [];
  for (const row of rows) {
    const want = wanted(row, sheet.moment ?? "before");
    const have = row.place === "file" ? vars[row.name] : sheet.states.get(`${row.place} ${row.name}`);
    const word = have === undefined ? "NOT STATED"
      : row.place !== "file" ? have
        : row.kind === "text" ? (have === want ? "right" : "wrong") : switchWord(row.name, have);
    const ok = have !== undefined && (want === "either" || have === want);
    shown.push({ ok, place: row.place, name: row.name, word, why: row.why });
    if (!ok) red.push(`${row.place} ${row.name}: ${word}, must be ${row.place === "file" ? (row.kind === "text" ? "right" : switchWord(row.name, want)) : want === "either" ? "stated" : want}`);
  }

  // What the build is given: the same values, and the 3D opening always on.
  const env = productionBuildEnv({}, "0".repeat(40), vars);
  if (env.NEXT_PUBLIC_W8_EXPERIENCE !== "1") red.push("build settings: the 3D opening is off");
  for (const r of fileRows) if (CANDIDATE_VARS[r.name]?.build && env[r.name] !== vars[r.name]) red.push(`build settings: ${r.name} differs between the pages and the Worker`);

  // What lies in the code instead of a setting.
  const notice = read(root, "src/data/privacy-notice-switch.ts");
  const live = constant(notice, "PRIVACY_NOTICE_LIVE") === true && /^\d{4}-\d{2}-\d{2}$/.test(constant(notice, "NEXT_NOTICE_VERSION") ?? "");
  if (!live) red.push(`code: the privacy notice is ${notice === null ? "not in this checkout" : "off or has no date"}`);
  const facts = read(root, "src/data/privacy-facts.ts");
  if (!/Cloudflare/.test(constant(facts, "PRIVACY_RECIPIENTS", "host") ?? "")) red.push("code: the privacy notice does not name Cloudflare as the host");
  if (typeof constant(facts, "PRIVACY_RECIPIENTS", "database") !== "string") red.push("code: the privacy notice does not name the provider of the database");
  const expected = constant(read(root, "src/server/mail-identity.ts"), "APPROVED_MAIL_IDENTITY", "fromName");
  if (expected !== "Yula Lab") red.push("code: the mail code does not expect the sender name Yula Lab");
  const old = oldHostNamed(root);
  if (old.length) red.push(`text: ${old.length} public text(s) name the old host, first ${old.slice(0, 3).join(", ")}`);
  red.push(...triggerProblems(root), ...deletionTimer(root));

  red.push(...contradictions({
    on: (name) => vars[name] === "1" || vars[name] === "true",
    state: (key) => sheet.states.get(key),
    notice: live,
    senderName: expected !== undefined && vars.YULA_FROM_NAME === expected,
    moment: sheet.moment,
  }));
  if (build) red.push(...checkBuild(root));
  return { red, rows: shown, moment: sheet.moment };
}

/** Empty sheet. The question marks are refused by `check`, so nothing can be forgotten. */
export function emptySheet(rows) {
  const parts = SHEET_PLACES.map((place) => [place, Object.fromEntries(rows.filter((r) => r.place === place).map((r) => [r.name, `? ${WORDS[r.kind].join(" / ")}`]))]);
  return JSON.stringify({ moment: `? ${MOMENTS.join(" / ")}`, ...Object.fromEntries(parts) }, null, 2);
}

function main(args) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const [mode, ...rest] = args;
  if (mode === "sheet" && !rest.length) return console.log(emptySheet(rowsFor(namesRead(root)))), 0;
  if (mode === "lines" && !rest.length) {
    for (const r of SETTINGS.filter((s) => s.place === "file")) console.log(`    "${r.name}": "${r.day}",`);
    return 0;
  }
  if (mode === "env" && !rest.length) {
    const vars = Object.fromEntries(SETTINGS.filter((s) => s.place === "file").map((r) => [r.name, r.day]));
    // The commit is left out: only the real build carries one.
    const build = productionBuildEnv({}, "0".repeat(40), vars);
    delete build.YULA_BUILD_SHA;
    for (const [name, value] of Object.entries({ ...vars, ...build })) console.log(`${name}=${value}`);
    return 0;
  }
  if (mode === "triggers" && !rest.length) {
    console.log(triggerTable(root));
    const problems = triggerProblems(root);
    for (const p of problems) console.error(`  x ${p}`);
    return problems.length ? 1 : 0;
  }
  const settingsOnly = rest.includes("--settings-only");
  const [file, ...more] = rest.filter((a) => a !== "--settings-only");
  if (mode !== "check" || !file || more.length || !existsSync(file)) {
    console.error("usage: node scripts/ops/cut-over-check.mjs sheet | check <sheet> [--settings-only] | lines | env | triggers");
    return 2;
  }
  const { red, rows, moment } = checkCandidate(root, readFileSync(file, "utf8"), { build: !settingsOnly });
  for (const r of rows) console.log(`${r.ok ? "ok " : "RED"}  ${r.place.padEnd(7)} ${r.name.padEnd(46)} ${r.word.padEnd(10)} ${r.why}`);
  for (const p of red) console.error(`  x ${p}`);
  console.log("\nNot covered, a person answers for it:");
  for (const p of FOR_A_PERSON) console.log(`  - ${p}`);
  const scope = `${rows.length} settings, ${moment ?? "unknown moment"} the move`;
  if (red.length) console.log(`\nRED (${red.length}) · ${scope}`);
  else if (settingsOnly) console.log(`\nSETTINGS GREEN · ${scope} · the finished build was NOT read: this is no go`);
  else console.log(`\nGREEN · ${scope} · finished build read`);
  return red.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) process.exit(main(process.argv.slice(2)));
