#!/usr/bin/env node
/**
 * YL-045: is this candidate the one the day needs? Reads names and states only, compares them with ONE list
 * (cut-over-list.mjs) and says GREEN or RED. No network, no account, nothing is changed. docs/operations/cut-over.md
 *
 *   node scripts/ops/cut-over-check.mjs sheet                          empty sheet for what only the panels know
 *   node scripts/ops/cut-over-check.mjs check <sheet> --expect-sha <the commit of the go> | --settings-only
 *   node scripts/ops/cut-over-check.mjs candidate --expect-sha <commit>   the same without the panels, before anything is entered there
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
import { CANDIDATE_VARS, checkArtifact, checkBuildRecord, checkConfig, checkSource, PROFILES, productionBuildEnv, readProfile } from "../cloudflare-profile.mjs";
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
  let broken = false;
  const walk = (node) => node.properties.map((p) => (!ts.isPropertyAssignment(p) ? (broken = true, { name: "", line: line(p), value: null, children: null }) : {
    name: ts.isStringLiteral(p.name) ? p.name.text : "",
    line: line(p),
    value: ts.isStringLiteral(p.initializer) ? p.initializer.text : null,
    children: ts.isObjectLiteralExpression(p.initializer) ? walk(p.initializer) : null,
  }));
  const tree = walk(top);
  return broken ? null : tree;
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
const NAME = /^[A-Z][A-Z0-9_]*[A-Z0-9]$/;

const memory = new Map();
/** Names of settings in one code file, read from its syntax tree. `whole`: takes "all the rest" of the settings, which nobody can list. */
function settingsIn(file, text) {
  const key = `${file}\n${text}`;
  if (memory.has(key)) return memory.get(key);
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, /x$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const names = new Set();
  let whole = false;
  const known = new Set(["env", "source"]); // the names the code gives to the settings; more are found below
  const bare = (node) => (node && (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node)) ? bare(node.expression) : node);
  const isEnv = (raw) => {
    const node = bare(raw);
    if (!node) return false;
    if (ts.isIdentifier(node)) return known.has(node.text);
    if (ts.isBinaryExpression(node)) return isEnv(node.left) || isEnv(node.right);
    return ts.isPropertyAccessExpression(node) && node.name.text === "env" || ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression) && node.argumentExpression.text === "env";
  };
  const holds = (node) => (ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node)) && (isEnv(node.initializer) || /\w*Env(Source|ironment)?\b/.test(node.type?.getText(source) ?? ""));
  const visit = (node, look) => { look(node); ts.forEachChild(node, (child) => visit(child, look)); };
  // Twice, so that a second name for a second name is known too.
  for (let i = 0; i < 2; i += 1) {
    visit(source, (node) => {
      if (holds(node) && ts.isIdentifier(node.name)) known.add(node.name.text);
      if (ts.isBindingElement(node) && node.propertyName?.getText(source) === "env" && ts.isIdentifier(node.name)) known.add(node.name.text);
    });
  }
  visit(source, (node) => {
    if (ts.isPropertyAccessExpression(node) && isEnv(node.expression) && NAME.test(node.name.text)) names.add(node.name.text);
    if (ts.isElementAccessExpression(node) && isEnv(node.expression) && ts.isStringLiteralLike(node.argumentExpression)) names.add(node.argumentExpression.text);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.InKeyword && isEnv(node.right) && ts.isStringLiteralLike(node.left)) names.add(node.left.text);
    if (holds(node) && ts.isObjectBindingPattern(node.name)) {
      for (const e of node.name.elements) {
        if (e.dotDotDotToken) whole = true;
        else if (NAME.test((e.propertyName ?? e.name).getText(source))) names.add((e.propertyName ?? e.name).getText(source));
      }
    }
    if (ts.isCallExpression(node) && /(^|\.)(env|\w+Env)$/.test(node.expression.getText(source)) && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) names.add(node.arguments[0].text);
    if (ts.isStringLiteralLike(node) && NAME.test(node.text) && SETTING_PREFIX.test(node.text)) names.add(node.text);
  });
  const answer = { names, whole };
  memory.set(key, answer);
  return answer;
}

/** Names of settings the candidate really reads, per place, and `whole`: files that take all of them at once. A name built from pieces at run time is not seen. */
export function namesRead(root) {
  const whole = [];
  const find = (files) => {
    const names = new Set();
    for (const f of files) {
      const found = settingsIn(f, read(root, f) ?? "");
      found.names.forEach((n) => names.add(n));
      if (found.whole) whole.push(f);
    }
    return names;
  };
  const github = new Set();
  for (const f of filesIn(root, ".github/workflows", /\.ya?ml$/)) {
    const text = (read(root, f) ?? "").replace(/^\s*#.*$/gm, "");
    for (const m of text.matchAll(/\b(?:secrets|vars)\s*(?:\.\s*|\[\s*["'])([A-Za-z_][A-Za-z0-9_]*)/g)) github.add(m[1]);
    const expressions = [...text.matchAll(/\$\{\{([\s\S]*?)\}\}|\bif:(.*)/g)].map((m) => (m[1] ?? m[2]).replace(/\b(?:secrets|vars)\s*(?:\.\s*[A-Za-z_]|\[\s*["'])/g, "").replace(/'[^']*'/g, ""));
    if (expressions.some((e) => /\b(secrets|vars)\b/.test(e)) || /\bsecrets\s*:\s*["']?inherit/.test(text)) whole.push(f);
  }
  const code = /\.[cm]?[jt]sx?$/;
  return {
    site: find([...filesIn(root, "src", code).filter((f) => !/\.(test|spec)\./.test(f)), "next.config.mjs"]),
    trigger: find(filesIn(root, "workers/mail-trigger", code)),
    purge: find(filesIn(root, "workers/purge", code)),
    github,
    whole,
  };
}

/** The published paragraphs a page gives up for one of `legal-text.json` while the notice is live, and their English words. */
function replacedTexts(root) {
  const { paragraphs = {} } = JSON.parse(read(root, "src/data/legal-text.json") ?? "{}");
  const whole = (id) => paragraphs[id]?.length > 0 && !paragraphs[id].some((part) => part.published);
  const words = new Set();
  const isReplaced = (node) => {
    if (!ts.isCallExpression(node) || node.expression.getText() !== "nextText") return false;
    const [id, , published] = node.arguments;
    if (!id || !ts.isStringLiteral(id) || !whole(id.text)) return false;
    const english = published && ts.isCallExpression(published) ? published.arguments[2] : undefined;
    if (english && ts.isStringLiteralLike(english)) words.add(english.text);
    return true;
  };
  return { words, isReplaced };
}

/**
 * Public words that name the old host: messages and every text of a page, its parts and its data. Comments do not count,
 * and with the notice live neither does what its switch takes off the pages.
 */
export function oldHostNamed(root, live = false) {
  const out = [];
  const replaced = replacedTexts(root);
  const switched = (node) => live && (replaced.isReplaced(node) || (ts.isVariableDeclaration(node) && node.name.getText() === "PUBLISHED_RECIPIENTS"));
  for (const f of filesIn(root, "public", /(^|\/)[^.]+$|\.(txt|json|webmanifest|xml|html|svg|md)$/)) if (OLD_HOST.test(read(root, f))) out.push(f);
  for (const dir of ["src/app", "src/components", "src/data", "src/content", "src/lib", "src/i18n", "src/server"]) {
    // Of the server code only what writes mail: the rest names the old host as a platform it can run on.
    for (const f of filesIn(root, dir, dir === "src/server" ? /\/mail[^/]*\.tsx?$/ : /\.(ts|tsx|json|md|mdx)$/)) {
      const text = read(root, f);
      if (!OLD_HOST.test(text)) continue;
      const file = ts.createSourceFile(f, text, ts.ScriptTarget.Latest, true, f.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
      const visit = (node) => {
        if (switched(node)) return;
        const words = ts.isStringLiteralLike(node) || ts.isJsxText(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node);
        if (words && OLD_HOST.test(node.text)) out.push(`${f}:${file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1}`);
        ts.forEachChild(node, visit);
      };
      if (/\.(json|mdx?)$/.test(f)) out.push(f);
      else visit(file);
    }
  }
  // After the pages: a paragraph they give up lies in the catalogues under its English words.
  const keys = [...replaced.words].map((words) => `${JSON.stringify(words)}:`);
  for (const f of filesIn(root, "messages", /\.json$/)) {
    read(root, f).split("\n").forEach((line, i) => { if (OLD_HOST.test(line) && !keys.some((key) => line.trim().startsWith(key))) out.push(`${f}:${i + 1}`); });
  }
  return out;
}

/** What is wrong with the file of a timer Worker: it must not be reachable, hold no value, keep its switch, and run its own code. */
function timerWorker(root, name, folder) {
  const file = `${folder}/wrangler.jsonc`;
  const text = read(root, file);
  if (text === null || read(root, `${folder}/src/index.ts`) === null) return { out: [`${name}: MISSING`] };
  const { config, error } = ts.parseConfigFileTextToJson(file, text);
  if (error || !config) return { out: [`${name}: ${file} could not be read`] };
  const out = [];
  if (config.workers_dev !== false || config.preview_urls !== false || config.route || config.routes || config.env) out.push(`${name}: it could be reached from outside`);
  if (config.vars) out.push(`${name}: a value lies in its file; its switch belongs to the founder`);
  if (config.keep_vars !== true) out.push(`${name}: a deploy would drop its switch`);
  if (config.main !== "src/index.ts") out.push(`${name}: its file starts other code than ${folder}/src/index.ts`);
  return { out, config };
}

export const mailTimer = (root) => timerWorker(root, "mail timer", "workers/mail-trigger").out;

/** The old host's daily deletion timer ends with the move, so another must stand ready: daily, closed, and not reachable from outside. */
export function deletionTimer(root) {
  const { out, config } = timerWorker(root, "deletion timer", "workers/purge");
  if (!config) return out.map((p) => p.replace(/MISSING$/, "MISSING, no published period would be kept after the move"));
  const crons = config.triggers?.crons;
  if (crons?.length !== 1 || !/^\d+ \d+ \* \* \*$/.test(crons[0])) out.push("deletion timer: MISSING, it does not run once a day");
  if (!/if \(!purgeEnabled\(env\)\) return "purge_disabled";/.test(read(root, "workers/purge/src/index.ts"))) out.push("deletion timer: its code does not ask the switch first");
  return out;
}

/** Pages that hold a form while the forms are on. */
export const FORM_PAGES = ["contact", "consulting", "studio", "delete-account/lifeos", "delete-account/motion"];

/** Languages of the site, from its own list: every one of them shows every form. */
export function languages(root) {
  const list = /SUPPORTED_LOCALES\s*=\s*\[([^\]]*)\]/.exec(read(root, "src/i18n/locales.ts") ?? "")?.[1] ?? "";
  return [...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

/** Every ready-made page and text of THIS finished build: `address -> text`, or null when it cannot be read. */
export function builtPages(root) {
  const pages = new Map();
  for (const f of filesIn(root, ".open-next/assets", /\.(html|txt|xml|webmanifest)$/)) pages.set(f.replace(/^\.open-next\/assets\/|\.html$/g, ""), read(root, f));
  const id = read(root, ".open-next/server-functions/default/.next/BUILD_ID")?.trim();
  if (!id) return pages;
  for (const f of filesIn(root, `.open-next/cache/${id}`, /\/\$\/.*\.cache$/)) {
    const page = f.replace(/^.*?\/\$\/|\.cache$/g, "");
    try {
      const entry = JSON.parse(read(root, f));
      const text = entry.html ?? entry.body;
      if (typeof text === "string") pages.set(page, text);
    } catch { pages.set(page, null); }
  }
  return pages;
}

/** What is wrong with the finished build, compared with the settings it should have been made with. */
export function checkBuild(root, commit) {
  const source = checkSource(root);
  const out = [...source.problems];
  if (source.head !== commit) out.push("source: the checked-out commit is not the one named with --expect-sha");
  // A damaged file is a finding, and its content must not come out with the error.
  try { out.push(...checkArtifact("production", root, source.head)); } catch { out.push("build: a file of the build could not be read"); }
  try { out.push(...checkBuildRecord(root, source.head)); } catch { out.push("build: the record of its settings could not be read"); }
  const pages = builtPages(root);
  const forms = languages(root).flatMap((l) => FORM_PAGES.map((p) => `${l}/${p}`));
  // What a visitor gets at the address without a language: the file, where there is one.
  if (forms.length) forms.push(...FORM_PAGES.filter((p) => pages.has(p)));
  if (!forms.length) out.push("build: the languages of the site could not be read");
  for (const page of forms) {
    if (!pages.has(page)) out.push(`build: page ${page} not found`);
    else if (pages.get(page) !== null && !/<form[\s>]/.test(pages.get(page))) out.push(`build: page ${page} was made without its form`);
  }
  const damaged = [...pages].filter(([, text]) => text === null).map(([page]) => page);
  if (damaged.length) out.push(`build: ${damaged.length} page(s) could not be read, first ${damaged.slice(0, 3).join(", ")}`);
  const named = [...pages].filter(([, text]) => OLD_HOST.test(text ?? "")).map(([page]) => page);
  if (named.length) out.push(`build: ${named.length} page(s) name the old host, first ${named.slice(0, 3).join(", ")}`);
  return out;
}

/** The settings of the mail sender that the switch does not name decide nothing. */
const wanted = (row, moment, provider) => (row.provider ? (row.provider === provider ? "there" : "either") : typeof row.day === "string" ? row.day : row.day[moment]);

/** A real day that is not in the future, in the time zone of the notice. */
export function noticeDay(text, now = new Date()) {
  if (typeof text !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const day = new Date(`${text}T00:00:00Z`);
  if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== text) return false;
  return text <= new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Istanbul", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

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
  const mail = (is.provider === "google" ? ["MAIL_GOOGLE_KEY", "MAIL_GOOGLE_USER"] : ["SENDGRID_API_KEY"]).every((k) => is.state(`site ${k}`) === "there");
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
 * The whole verdict: `{ red: [...], rows: [...] }`. `sheetText` null: the panels are not judged, only file, code and build. `build: false` leaves the finished build out; the caller must say so.
 * @param {string} root
 * @param {string | null} sheetText
 * @param {{ build?: boolean, commit?: string | null }} [options]
 */
export function checkCandidate(root, sheetText, { build = true, commit } = {}) {
  const red = [];
  const names = namesRead(root);
  const all = rowsFor(names);
  const rows = sheetText === null ? all.filter((r) => r.place === "file") : all;
  const known = (place) => new Set([...SETTINGS.filter((r) => (place === "site" ? ["site", "file"] : [place]).includes(r.place)).map((r) => r.name), ...NOT_A_SETTING]);
  for (const place of ["site", "trigger", "purge", "github"]) {
    for (const name of [...names[place]].filter((n) => !known(place).has(n)).sort()) red.push(`list: the ${place} code reads ${name}, which is not on the list`);
  }
  red.push(...names.whole.map((f) => `list: ${f} takes all settings at once; name each one`));
  if (!names.site.size || !names.trigger.size || !names.github.size) red.push("source: no settings found in the code; is this the checkout of the candidate?");

  let profile;
  try { profile = readProfile(root, "production"); } catch { return { red: [...red, `${PROFILES.production.file}: missing or not readable`], rows: [], moment: null }; }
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
  const sender = read(root, "src/data/mail-provider-switch.ts");
  const provider = sender === null ? "sendgrid" : constant(sender, "MAIL_PROVIDER");
  if (!["sendgrid", "google"].includes(provider)) red.push("code: the switch of the mail sender names none that is known");
  // Without a sheet the panels count as filled in rightly, so that only the candidate itself can be red.
  const sheet = sheetText !== null ? readSheet(sheetText, rows)
    : { moment: "before", problems: [], states: new Map(all.filter((r) => r.place !== "file").map((r) => [`${r.place} ${r.name}`, wanted(r, "before", provider)])) };
  red.push(...sheet.problems);

  const shown = [];
  for (const row of rows) {
    const want = wanted(row, sheet.moment ?? "before", provider);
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
  const live = constant(notice, "PRIVACY_NOTICE_LIVE") === true && noticeDay(constant(notice, "NEXT_NOTICE_VERSION"));
  if (!live) red.push(`code: the privacy notice is ${notice === null ? "not in this checkout" : "off, or its date is missing, not a day or still to come"}`);
  const facts = read(root, "src/data/privacy-facts.ts");
  if (!["Cloudflare", "Cloudflare, Inc."].includes(constant(facts, "NEXT_RECIPIENTS", "host"))) red.push("code: the privacy notice does not name Cloudflare as the host");
  if (!/\p{L}{2}/u.test(constant(facts, "NEXT_RECIPIENTS", "database") ?? "")) red.push("code: the privacy notice does not name the provider of the database");
  if (!/\bline1: \{/.test(read(root, "src/data/legal-places.ts") ?? "")) red.push("code: the legal texts are not ready");
  const expected = constant(read(root, "src/server/mail-identity.ts"), "APPROVED_MAIL_IDENTITY", "fromName");
  if (expected !== "Yula Lab") red.push("code: the mail code does not expect the sender name Yula Lab");
  const old = oldHostNamed(root, Boolean(live));
  if (old.length) red.push(`text: ${old.length} public text(s) name the old host, first ${old.slice(0, 3).join(", ")}`);
  red.push(...triggerProblems(root), ...mailTimer(root), ...deletionTimer(root));

  red.push(...contradictions({
    on: (name) => vars[name] === "1" || vars[name] === "true",
    state: (key) => sheet.states.get(key),
    notice: live,
    provider,
    senderName: expected !== undefined && vars.YULA_FROM_NAME === expected,
    moment: sheet.moment,
  }));
  if (build) red.push(...checkBuild(root, commit));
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
  const noPanels = mode === "candidate" && rest.length === 2;
  if (noPanels) rest.unshift("");
  const settingsOnly = rest.length === 2 && rest[1] === "--settings-only";
  const commit = rest.length === 3 && rest[1] === "--expect-sha" && /^[0-9a-f]{40}$/.test(rest[2]) ? rest[2] : null;
  if (!(noPanels && commit) && (mode !== "check" || !(settingsOnly || commit) || !existsSync(rest[0]))) {
    console.error("usage: node scripts/ops/cut-over-check.mjs sheet | check <sheet> (--expect-sha <40 characters> | --settings-only) | candidate --expect-sha <40 characters> | lines | env | triggers");
    return 2;
  }
  const { red, rows, moment } = checkCandidate(root, noPanels ? null : readFileSync(rest[0], "utf8"), { build: !settingsOnly, commit });
  for (const r of rows) console.log(`${r.ok ? "ok " : "RED"}  ${r.place.padEnd(7)} ${r.name.padEnd(46)} ${r.word.padEnd(10)} ${r.why}`);
  for (const p of red) console.error(`  x ${p}`);
  console.log("\nNot covered, a person answers for it:");
  for (const p of FOR_A_PERSON) console.log(`  - ${p}`);
  const scope = `${rows.length} settings, ${moment ?? "unknown moment"} the move`;
  if (red.length) console.log(`\nRED (${red.length}) · ${scope}`);
  else if (noPanels) console.log(`\nCANDIDATE GREEN · ${scope} · commit ${commit} · the panels were NOT read: no go for the domain`);
  else if (settingsOnly) console.log(`\nSETTINGS GREEN · ${scope} · the finished build was NOT read: this is no go`);
  else console.log(`\nGREEN · ${scope} · finished build read · commit ${commit}`);
  return red.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) process.exit(main(process.argv.slice(2)));
