#!/usr/bin/env node
/**
 * YL-045: is this candidate the one the day needs? Reads names and states only, compares them with ONE list
 * (cut-over-list.mjs) and says GREEN or RED. No network, no account, nothing is changed. docs/operations/cut-over.md
 *
 *   node scripts/ops/cut-over-check.mjs sheet                          empty sheet for what only the panels know
 *   node scripts/ops/cut-over-check.mjs check <sheet> --expect-sha <the commit of the go> | --settings-only
 *   node scripts/ops/cut-over-check.mjs candidate --expect-sha <commit>   the same without the panels, before anything is entered there
 *   … check | candidate … --first-move                                 the other kind: the finished site with forms, database, mail and counting closed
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
import { FIRST_MOVE_NOT_ASKED, firstMoveDay, FOR_A_PERSON, FOR_A_PERSON_FIRST_MOVE, KINDS, MOMENTS, NOT_A_SETTING, SETTINGS, SHEET_PLACES, WORDS } from "./cut-over-list.mjs";
import { triggerProblems, triggerTable } from "./cut-over-triggers.mjs";
import { linesOf } from "./terms-in-force.mjs";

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

/** The published words in `text(locale, tr, en)`, or in `hostProviders(locale, text(…))` around it. */
const englishOf = (node) => {
  if (!node || !ts.isCallExpression(node)) return undefined;
  if (node.expression.getText() === "hostProviders") return englishOf(node.arguments[1]);
  const english = node.arguments[2];
  return english && ts.isStringLiteralLike(english) ? english.text : undefined;
};

/**
 * What a page gives up, and its English words: while the notice is live the paragraphs that `legal-text.json` has whole, and from
 * the day of the move on the published sentence on the host and the host of today in the recipients (src/lib/host-text.ts).
 */
function replacedTexts(root, live, moved) {
  const { paragraphs = {} } = JSON.parse(read(root, "src/data/legal-text.json") ?? "{}");
  const whole = (id) => paragraphs[id]?.length > 0 && !paragraphs[id].some((part) => part.published);
  const words = new Set();
  const giveUp = (published) => {
    const english = englishOf(published);
    if (english !== undefined) words.add(english);
    return true;
  };
  const isReplaced = (node) => {
    if (live && ts.isVariableDeclaration(node) && node.name.getText() === "PUBLISHED_RECIPIENTS") return true;
    if (!ts.isCallExpression(node)) return false;
    const [id, , published] = node.arguments;
    if (live && node.expression.getText() === "nextText" && id && ts.isStringLiteral(id) && whole(id.text)) return giveUp(published);
    return moved && node.expression.getText() === "hostProviders" && giveUp(node);
  };
  /** `HOST_MOVE_DAY === null ? <today> : <after the move>`: only its first half is given up. */
  const givenUpHalf = (node) => (moved && ts.isConditionalExpression(node) && node.condition.getText() === "HOST_MOVE_DAY === null" ? node.whenTrue : undefined);
  return { words, isReplaced, givenUpHalf };
}

/**
 * Public words that name the old host: messages and every text of a page, its parts and its data. Comments do not count,
 * and neither does what the notice, when live, or the day of the move, when it has come, takes off the pages.
 */
export function oldHostNamed(root, live = false, moved = false) {
  const out = [];
  const replaced = replacedTexts(root, live, moved);
  for (const f of filesIn(root, "public", /(^|\/)[^.]+$|\.(txt|json|webmanifest|xml|html|svg|md)$/)) if (OLD_HOST.test(read(root, f))) out.push(f);
  for (const dir of ["src/app", "src/components", "src/data", "src/content", "src/lib", "src/i18n", "src/server"]) {
    // Of the server code only what writes mail: the rest names the old host as a platform it can run on.
    for (const f of filesIn(root, dir, dir === "src/server" ? /\/mail[^/]*\.tsx?$/ : /\.(ts|tsx|json|md|mdx)$/)) {
      const text = read(root, f);
      if (!OLD_HOST.test(text)) continue;
      const file = ts.createSourceFile(f, text, ts.ScriptTarget.Latest, true, f.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
      const visit = (node) => {
        if (replaced.isReplaced(node)) return;
        const words = ts.isStringLiteralLike(node) || ts.isJsxText(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node);
        if (words && OLD_HOST.test(node.text)) out.push(`${f}:${file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1}`);
        const half = replaced.givenUpHalf(node);
        ts.forEachChild(node, (child) => { if (child !== half) visit(child); });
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

/** Every ready-made page and text of THIS finished build, `[address, text]`, or null when it cannot be read. A page that lies in front of the site and in the page cache comes twice. */
export function builtPages(root) {
  const pages = [];
  for (const f of filesIn(root, ".open-next/assets", /\.(html|txt|xml|webmanifest)$/)) pages.push([f.replace(/^\.open-next\/assets\/|\.html$/g, ""), read(root, f)]);
  const id = read(root, ".open-next/server-functions/default/.next/BUILD_ID")?.trim();
  if (!id) return pages;
  for (const f of filesIn(root, `.open-next/cache/${id}`, /\/\$\/.*\.cache$/)) {
    const page = f.replace(/^.*?\/\$\/|\.cache$/g, "");
    try {
      const entry = JSON.parse(read(root, f));
      const text = entry.html ?? entry.body;
      if (typeof text === "string") pages.push([page, text]);
    } catch { pages.push([page, null]); }
  }
  return pages;
}

const HOLDS_FORM = /<form[\s>]/i;
/** What takes something in without a form tag. The page of LifeOS has a demo with sliders that send nothing. */
const TAKES_IN = /<(?:input|textarea|iframe|object|embed)\b|<[^>]*\s(?:formaction|contenteditable)\b/i;
const DEMO_PAGE = /(?:^|\/)projects\/lifeos$/;
/** Words that stand in a page and that nobody sees, or sees struck out. */
const UNSEEN = /<(?:del|s|strike|template|noscript)\b|<[^>]*\s(?:hidden(?=[\s=>"])|style="[^"]*(?:display:\s*none|visibility:\s*hidden)|class="(?:[^"]*\s)?(?:hidden|invisible)(?=[\s"]))/i;
/** The page Next shows when all else failed: its only button, "Reload", stands in a form of its own and sends nothing. */
const NEXT_OWN = "_global-error";
/** Pages that say which company hosts the site, from the day of the move on, and which text of `host-text.json`. */
export const HOST_PAGES = { privacy: "site", "privacy/motion": "motion" };
/** Pages with a version of that day, and which entries of `host-text.json` stand under "What changed" there (`src/lib/host-text.ts`). */
export const MOVED_PAGES = { privacy: [], "privacy/motion": ["change", "periods", "notice"], "delete-account/motion": ["deletionPeriods"], "privacy/lifeos": ["supportPeriods"] };
/** Where a form would be: which address of ours stands there, and how often at least. `studio` leads to the contact page while it is closed. */
const CLOSED_PLACES = { contact: { support: 3, yula: 1 }, consulting: { yula: 1 }, "delete-account/lifeos": { support: 2 }, "delete-account/motion": { support: 1 } };
const NEW_HOST = "Cloudflare, Inc.";
const hostTexts = (root) => { try { return JSON.parse(read(root, "src/data/host-text.json") ?? "{}"); } catch { return {}; } };
const mainOf = (html) => html.match(/<main\b[^>]*>([\s\S]*)<\/main>/i)?.[1] ?? "";
const allOf = (names) => [...new Set(names)].join(", ");

/** The full version: every page that has a form holds it, in every language and in every copy. */
function formsMissing(root, pages) {
  const forms = languages(root).flatMap((l) => FORM_PAGES.map((p) => `${l}/${p}`));
  // What a visitor gets at the address without a language: the file, where there is one.
  forms.push(...FORM_PAGES.filter((p) => pages.some(([page]) => page === p)));
  return forms.flatMap((name) => {
    const copies = pages.filter(([page]) => page === name);
    if (!copies.length) return [`build: page ${name} not found`];
    return copies.some(([, text]) => text !== null && !HOLDS_FORM.test(text)) ? [`build: page ${name} was made without its form`] : [];
  });
}

/** The notice version of words written after the move of this day (`src/lib/consent.ts`), or undefined where none is listed. */
const newWordsDay = (root, day) => constant(read(root, "src/lib/consent.ts"), "NEW_WORDS_AFTER_MOVE", String(day));

/** The first move: no page takes anything in, the places of the forms show our mail address, and the pages of that day say what the day brings, each in its language. */
function firstMovePages(root, pages, day) {
  const out = [];
  const words = newWordsDay(root, day);
  const holding = pages.filter(([page, text]) => page !== NEXT_OWN && (HOLDS_FORM.test(text ?? "") || (!DEMO_PAGE.test(page) && TAKES_IN.test(mainOf(text ?? ""))))).map(([page]) => page);
  if (holding.length) out.push(`build: ${holding.length} page(s) hold a form, first ${holding.slice(0, 3).join(", ")}`);
  const texts = hostTexts(root);
  const locales = languages(root);
  const closed = Object.keys(CLOSED_PLACES);
  const names = [...new Set([...closed, ...Object.keys(MOVED_PAGES)])];
  for (const name of locales.flatMap((l) => names.map((p) => `${l}/${p}`))) if (!pages.some(([page]) => page === name)) out.push(`build: page ${name} not found`);
  // Every copy, also those at the addresses without a language and the ones kept for a failing Worker.
  const last = (page, list) => list.find((p) => page === p || page.endsWith(`/${p}`));
  for (const [page, text] of pages) {
    const place = last(page, closed);
    const about = last(page, Object.keys(MOVED_PAGES).reverse());
    if (text === null || (!place && !about)) continue;
    const main = mainOf(text);
    // The address decides the language; one without a language is English.
    const locale = locales.find((l) => page.startsWith(`${l}/`)) ?? "en";
    if (/<html\b[^>]*\blang="([^"]+)"/.exec(text)?.[1] !== locale) out.push(`build: page ${page} is not in the language of its address`);
    if (place) {
      const shown = (name) => main.match(new RegExp(`<a\\b[^>]*\\bhref="mailto:${name}@yulalab\\.com["?]`, "g"))?.length ?? 0;
      if (Object.entries(CLOSED_PLACES[place]).some(([name, times]) => shown(name) < times)) out.push(`build: page ${page} shows no mail address of ours where its form would be, or not every one`);
      if (/<button\b/i.test(main)) out.push(`build: page ${page} has a button where its form would be`);
    }
    if (!about) continue;
    const lines = linesOf(main);
    const says = (name) => Boolean(texts[name]?.[locale]) && lines.some((line) => line.includes(texts[name][locale]));
    if (UNSEEN.test(main)) out.push(`build: page ${page} holds words nobody sees`);
    if (HOST_PAGES[about] && !says(HOST_PAGES[about])) out.push(`build: page ${page} does not say which company hosts the site`);
    // /privacy dates its words by the notice version: the day of the move, or of the words written after it.
    const dated = about === "privacy" && words !== undefined ? words : day;
    if (!lines.some((line) => line.includes(String(dated)))) out.push(`build: page ${page} does not show ${dated === day ? "the day of the move" : "the notice version"}`);
    if (!MOVED_PAGES[about].every(says)) out.push(`build: page ${page} does not list what changed on that day`);
  }
  return out;
}

/**
 * What is wrong with the finished build, compared with the settings it should have been made with.
 * @param {string} root
 * @param {string | null | undefined} commit
 * @param {"full" | "first move"} [kind]
 * @param {string | null} [day] the day of the move that the source names
 */
export function checkBuild(root, commit, kind = "full", day = null) {
  const source = checkSource(root);
  const out = [...source.problems];
  if (source.head !== commit) out.push("source: the checked-out commit is not the one named with --expect-sha");
  // A damaged file is a finding, and its content must not come out with the error.
  try { out.push(...checkArtifact("production", root, source.head)); } catch { out.push("build: a file of the build could not be read"); }
  try { out.push(...checkBuildRecord(root, source.head)); } catch { out.push("build: the record of its settings could not be read"); }
  const pages = builtPages(root);
  if (!languages(root).length) out.push("build: the languages of the site could not be read");
  else out.push(...(kind === "full" ? formsMissing(root, pages) : firstMovePages(root, pages, day)));
  const damaged = pages.filter(([, text]) => text === null).map(([page]) => page);
  if (damaged.length) out.push(`build: ${damaged.length} page(s) could not be read, first ${damaged.slice(0, 3).join(", ")}`);
  const named = pages.filter(([, text]) => OLD_HOST.test(text ?? "")).map(([page]) => page);
  if (named.length) out.push(`build: ${named.length} page(s) name the old host, first ${named.slice(0, 3).join(", ")}`);
  return out;
}

/** The settings of the mail sender that the switch does not name decide nothing. */
const wanted = (row, moment, provider, kind) => {
  if (kind === "full" && row.provider) return row.provider === provider ? "there" : "either";
  const day = kind === "full" ? row.day : firstMoveDay(row);
  return typeof day === "string" ? day : day[moment];
};

const siteToday = (now = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Istanbul", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);

/** A real day that is not in the future, in the time zone of the notice. The day of the move has to be one too. */
export function noticeDay(text, now = new Date()) {
  if (typeof text !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const day = new Date(`${text}T00:00:00Z`);
  if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== text) return false;
  return text <= siteToday(now);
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

/** What each mail sender cannot do without. A name that is not here is no sender. */
const SENDER_KEYS = { sendgrid: ["SENDGRID_API_KEY"], google: ["MAIL_GOOGLE_KEY", "MAIL_GOOGLE_USER"], ses: ["MAIL_SES_KEY_ID", "MAIL_SES_SECRET_KEY"] };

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
  const mail = (SENDER_KEYS[is.provider] ?? SENDER_KEYS.sendgrid).every((k) => is.state(`site ${k}`) === "there");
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

/** The sender name the mail code expects. */
const senderExpected = (root) => constant(read(root, "src/server/mail-identity.ts"), "APPROVED_MAIL_IDENTITY", "fromName");

/** What the full version needs in the code instead of a setting. */
function fullCode(root, notice, live) {
  const out = [];
  if (!live) out.push(`code: the privacy notice is ${notice === null ? "not in this checkout" : "off, or its date is missing, not a day or still to come"}`);
  const facts = read(root, "src/data/privacy-facts.ts");
  if (!["Cloudflare", "Cloudflare, Inc."].includes(constant(facts, "NEXT_RECIPIENTS", "host"))) out.push("code: the privacy notice does not name Cloudflare as the host");
  if (!/\p{L}{2}/u.test(constant(facts, "NEXT_RECIPIENTS", "database") ?? "")) out.push("code: the privacy notice does not name the provider of the database");
  if (!/\bline1: \{/.test(read(root, "src/data/legal-places.ts") ?? "")) out.push("code: the legal texts are not ready");
  if (senderExpected(root) !== "Yula Lab") out.push("code: the mail code does not expect the sender name Yula Lab");
  return out;
}

/** What the first move needs in the code instead of a setting; what it leaves out stands in `FIRST_MOVE_NOT_ASKED`. */
function firstMoveCode(root, notice, profile) {
  const out = [];
  if (constant(notice, "PRIVACY_NOTICE_LIVE") !== false) out.push("code: the privacy notice is on, or its switch could not be read; it belongs to the full version");
  if (profile.hyperdrive) out.push(`${PROFILES.production.file}: names a way to a database, and this version has none`);
  const texts = hostTexts(root);
  const without = languages(root).filter((l) => Object.values(HOST_PAGES).some((part) => !texts[part]?.[l]?.includes(NEW_HOST)));
  if (without.length) out.push(`code: the sentence on the host is missing or does not name ${NEW_HOST} in ${allOf(without)}`);
  return out;
}

/**
 * The whole verdict: `{ red: [...], rows: [...] }`. `sheetText` null: the panels are not judged, only file, code and build. `build: false` leaves the finished build out; the caller must say so.
 * `kind`: which version the candidate says it is. Each kind asks for the opposite of the other at the notice, the forms, their secrets and the built pages.
 * @param {string} root
 * @param {string | null} sheetText
 * @param {{ build?: boolean, commit?: string | null, kind?: "full" | "first move", moveDay?: string }} [options] `moveDay`: the day the
 *   first move happened, when this version is built later than that; without it the source has to name today
 */
export function checkCandidate(root, sheetText, { build = true, commit, kind = "full", moveDay } = {}) {
  if (!KINDS.includes(kind)) throw new Error(`the kind of a candidate is one of ${KINDS.join(", ")}`);
  const first = kind === "first move";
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
  if (!first && !Object.hasOwn(SENDER_KEYS, provider)) red.push("code: the switch of the mail sender names none that is known");
  // Without a sheet the panels count as filled in rightly, so that only the candidate itself can be red.
  const sheet = sheetText !== null ? readSheet(sheetText, rows)
    : { moment: "before", problems: [], states: new Map(all.filter((r) => r.place !== "file").map((r) => [`${r.place} ${r.name}`, wanted(r, "before", provider, kind)])) };
  red.push(...sheet.problems);

  const shown = [];
  for (const row of rows) {
    const want = wanted(row, sheet.moment ?? "before", provider, kind);
    const have = row.place === "file" ? vars[row.name] : sheet.states.get(`${row.place} ${row.name}`);
    // In the first move the file may leave out what is closed: the code reads a missing switch as off, and nothing uses a missing text.
    const left = first && row.place === "file" && have === undefined && want !== "1" && want !== "true";
    const word = left ? (row.kind === "text" ? "not there" : "off") : have === undefined ? "NOT STATED"
      : row.place !== "file" ? have
        : row.kind === "text" ? (have === row.day ? "right" : "wrong") : switchWord(row.name, have);
    const ok = left || (have !== undefined && (row.place === "file" && row.kind === "text" ? have === row.day : want === "either" || have === want));
    shown.push({ ok, place: row.place, name: row.name, word, why: first && want !== row.day ? `${want === "either" ? "decides nothing in this version" : "closed in this version"} (${row.why})` : row.why });
    if (!ok) red.push(`${row.place} ${row.name}: ${word}, must be ${row.place === "file" ? (row.kind === "text" ? "right" : switchWord(row.name, want)) : want === "either" ? "stated" : want}`);
  }

  // What the build is given: the same values, and the 3D opening always on.
  const env = productionBuildEnv({}, "0".repeat(40), vars);
  if (env.NEXT_PUBLIC_W8_EXPERIENCE !== "1") red.push("build settings: the 3D opening is off");
  for (const r of fileRows) if (CANDIDATE_VARS[r.name]?.build && env[r.name] !== vars[r.name]) red.push(`build settings: ${r.name} differs between the pages and the Worker`);

  // What lies in the code instead of a setting.
  const notice = read(root, "src/data/privacy-notice-switch.ts");
  const live = constant(notice, "PRIVACY_NOTICE_LIVE") === true && noticeDay(constant(notice, "NEXT_NOTICE_VERSION"));
  const day = constant(read(root, "src/data/host-move.ts"), "HOST_MOVE_DAY");
  const moved = noticeDay(day);
  if (!moved && (first || day !== null)) red.push("code: the day of the move is missing, not a day or still to come, so the pages do not say who hosts the site");
  if (first && moved && day !== (moveDay ?? siteToday())) red.push(`code: the day of the move is ${day}, not ${moveDay ?? "today"}; a version built after the move names its day with --move-day`);
  if (first) red.push(...firstMoveCode(root, notice, profile));
  else red.push(...fullCode(root, notice, live));
  const words = moved ? newWordsDay(root, day) : undefined;
  if (first && words !== undefined && !(noticeDay(words) && words > day)) red.push(`code: the notice version ${words} is not a day, still to come or not after the day of the move`);
  const old = oldHostNamed(root, Boolean(live), moved);
  if (old.length) red.push(`text: ${old.length} public text(s) name the old host, first ${old.slice(0, 3).join(", ")}`);
  red.push(...triggerProblems(root), ...mailTimer(root), ...deletionTimer(root));

  const expected = senderExpected(root);
  red.push(...contradictions({
    on: (name) => vars[name] === "1" || vars[name] === "true",
    state: (key) => sheet.states.get(key),
    notice: live,
    provider,
    senderName: expected !== undefined && vars.YULA_FROM_NAME === expected,
    moment: sheet.moment,
  }));
  if (build) red.push(...checkBuild(root, commit, kind, day));
  return { red, rows: shown, moment: sheet.moment, day: moved ? day : null };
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
  const first = ["check", "candidate"].includes(mode) && rest.includes("--first-move");
  if (first) rest.splice(rest.indexOf("--first-move"), 1);
  const named = first ? rest.indexOf("--move-day") : -1;
  const moveDay = named >= 0 && noticeDay(rest[named + 1]) ? rest.splice(named, 2)[1] : undefined;
  const noPanels = mode === "candidate" && rest.length === 2;
  if (noPanels) rest.unshift("");
  const settingsOnly = rest.length === 2 && rest[1] === "--settings-only";
  const commit = rest.length === 3 && rest[1] === "--expect-sha" && /^[0-9a-f]{40}$/.test(rest[2]) ? rest[2] : null;
  if (!(noPanels && commit) && (mode !== "check" || !(settingsOnly || commit) || !existsSync(rest[0]))) {
    console.error("usage: node scripts/ops/cut-over-check.mjs sheet | check <sheet> (--expect-sha <40 characters> | --settings-only) | candidate --expect-sha <40 characters> | lines | env | triggers; check and candidate also with --first-move, and that with --move-day <YYYY-MM-DD> for a version built after the move");
    return 2;
  }
  const { red, rows, moment, day } = checkCandidate(root, noPanels ? null : readFileSync(rest[0], "utf8"), { build: !settingsOnly, commit, kind: first ? "first move" : "full", moveDay });
  for (const r of rows) console.log(`${r.ok ? "ok " : "RED"}  ${r.place.padEnd(7)} ${r.name.padEnd(46)} ${r.word.padEnd(10)} ${r.why}`);
  for (const p of red) console.error(`  x ${p}`);
  if (first) {
    console.log("\nNot asked in the first move, and why:");
    for (const [what, why] of FIRST_MOVE_NOT_ASKED) console.log(`  - ${what}: ${why}`);
  }
  console.log("\nNot covered, a person answers for it:");
  for (const p of first ? FOR_A_PERSON_FIRST_MOVE : FOR_A_PERSON) console.log(`  - ${p}`);
  const scope = `${rows.length} settings, ${moment ?? "unknown moment"} the move${first ? ` · day of the move on the pages: ${day ?? "none"} · forms, database, mail, counting and Studio closed: this says nothing about the full version` : ""}`;
  const name = first ? "FIRST MOVE " : "";
  if (red.length) console.log(`\n${name}RED (${red.length}) · ${scope}`);
  else if (noPanels) console.log(`\n${name}CANDIDATE GREEN · ${scope} · commit ${commit} · the panels were NOT read: no go for the domain`);
  else if (settingsOnly) console.log(`\n${name}SETTINGS GREEN · ${scope} · the finished build was NOT read: this is no go`);
  else console.log(`\n${name}GREEN · ${scope} · finished build read · commit ${commit}`);
  return red.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) process.exit(main(process.argv.slice(2)));
