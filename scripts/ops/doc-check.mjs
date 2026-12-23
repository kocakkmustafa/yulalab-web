#!/usr/bin/env node
/**
 * YL-083: do the documents say what the code does? Compares names and figures, never by eye, and prints what it could
 * NOT compare. No network, no account, nothing is changed. tests/doc-check.test.ts runs it in CI: a new difference is red.
 *
 *   node scripts/ops/doc-check.mjs           the differences, and per document what was compared
 *   node scripts/ops/doc-check.mjs --open    also every code word and figure that was not compared
 *
 * Exit 0 no difference, 1 a difference. A difference is repaired at the side that is wrong. Figures and exceptions:
 * doc-check-list.mjs.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { findTriggers } from "./cut-over-triggers.mjs";
import { SETTINGS } from "./cut-over-list.mjs";
import { FACTS, NOT_HERE, SAME_LISTS } from "./doc-check-list.mjs";

/** Records of their time: they may name what is gone. */
const HISTORY = /^docs\/(arsiv|superpowers|yula-execution)\//;
const BINARY = /\.(png|webp|jpe?g|gif|ico|woff2?|ttf|otf|bin|avif|glb|mp[34]|pdf|zip)$/;
const FILE = /\.(tsx?|[cm]?js|py|sh|sql|ya?ml|md|jsonc?|toml|txt|pl)$/;
const TOP = /^(\.github|src|docs|scripts|tests|e2e|db|workers|messages|public|netlify|patches|drafts)\//;
/** A figure with a unit: the claims a reader acts on. */
const FIGURE = /(?<![\w.:/-])\d[\d.,]*\s?(?:%|(?:ms|s|sec|sn|min|dk|h|hours?|saat|days?|gün|weeks?|hafta|months?|ay|years?|yıl|minutes?|dakika|seconds?|saniye|bytes?|bayt|MB|GB|KB|mails?|rows?|satır|jobs?|attempts?|connections?)(?![\p{L}\w]))/gu;

/** The checkout as the check sees it. `edit` replaces or adds files for the tests. */
export function readCheckout(root, edit = {}) {
  const files = [...new Set([...execFileSync("git", ["ls-files", "-co", "--exclude-standard"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 26 }).split("\n").filter((f) => f && existsSync(path.join(root, f))), ...Object.keys(edit)])]
    .filter((f) => edit[f] !== null);
  const memory = new Map();
  const read = (f) => {
    if (typeof edit[f] === "string") return edit[f];
    if (!memory.has(f)) memory.set(f, existsSync(path.join(root, f)) ? readFileSync(path.join(root, f), "utf8") : "");
    return memory.get(f);
  };
  const own = /^(scripts\/ops|tests)\/doc-check|^scripts\/ops\/cut-over-list|^\.github\/ci\/(reviewed\/|tree-pin|published-files)|^pnpm-lock\.yaml$/;
  const text = files.filter((f) => !BINARY.test(f) && !own.test(f) && !/\.md$/.test(f));
  const isTest = (f) => /^(tests|e2e)\//.test(f);
  // Tests hold old names on purpose ("must not come back"), so a name that only a test knows proves nothing about the site.
  const code = text.filter((f) => !isTest(f)).map(read).join("\n");
  const tests = text.filter(isTest).map(read).join("\n");
  return { root, files, read, code, tests, testNames: new Set([...tests.matchAll(/\b(?:const|let|def|class)\s+([A-Z][A-Z0-9_]+)\b/g)].map((m) => m[1])), flat: code.replace(/\s+/g, " "), words: new Set(code.match(/[\p{L}_$][\p{L}\p{N}_$]*/gu)), testWords: new Set(tests.match(/[\p{L}_$][\p{L}\p{N}_$]*/gu)) };
}

export const documents = (files) => files.filter((f) => /\.md$/.test(f) && !HISTORY.test(f) && !/^tests\/fixtures\//.test(f)).sort();

/** Code words of a document: `{ text, line, block }`. A line of a fenced block is one entry; a `\` joins the next line. */
export function codeWords(text) {
  const out = [];
  let fence = null;
  let held = null;
  const plain = text.split("\n").map((raw, i) => {
    const mark = /^\s*(```+|~~~+)/.exec(raw);
    if (mark) { fence = fence ? null : mark[1]; return ""; }
    if (!fence) return raw;
    const body = (held?.text ?? "") + raw.trim();
    if (body.endsWith("\\")) held = { text: `${body.slice(0, -1)} `, line: held?.line ?? i + 1 };
    else { if (body) out.push({ text: body.replace(/\s+/g, " "), line: held?.line ?? i + 1, block: true }); held = null; }
    return "";
  }).join("\n");
  for (const m of plain.matchAll(/(?<!`)(`+)(?!`)([\s\S]*?[^`])\1(?!`)/g)) {
    if (/\n\s*\n/.test(m[2])) continue;
    out.push({ text: m[2].replace(/\s+/g, " ").trim(), line: plain.slice(0, m.index).split("\n").length, block: false });
  }
  return out.sort((a, b) => a.line - b.line);
}

/** `src/<x>/*.ts`, `{a,b}.ts`, `docs/…` as a pattern over the files of the checkout. */
function pattern(name) {
  const parts = name.replace(/\(x\)$/, "{x,}").replace(/[\w.-]+(?:\|[\w.-]+)+/g, (m) => `{${m.replace(/\|/g, ",")}}`).split(/(<[^>]*>|\*\*\/|\*\*|\*|\{[^}]*\}|…|\.{3})/).map((p) =>
    /^<.*>$/.test(p) ? "[^/]+" : p === "**/" ? "(?:.*/)?" : p === "**" || p === "…" || p === "..." ? ".*" : p === "*" ? "[^/]*"
      : /^\{.*,.*\}$/.test(p) ? `(?:${p.slice(1, -1).split(",").map((s) => s.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`
        : p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`(?:^|/)${parts.join("")}(?:$|/)`);
}

/** Does a line name this file, by its whole path or by its bare name? `workers/a/x.jsonc` does not name `workers/b/x.jsonc`. */
const namesFile = (line, file) => line.includes(file) || line.split(/[^\w./-]+/).includes(path.posix.basename(file));

/** Titles of a document as GitHub makes addresses of them. */
export const anchors = (text) => new Set(text.replace(/^(```|~~~)[\s\S]*?^\1/gm, "").split("\n").filter((l) => /^#{1,6}\s/.test(l))
  .map((l) => l.replace(/^#+\s+/, "").trim().toLowerCase().replace(/[^\p{L}\p{N}\p{M} _-]/gu, "").replace(/ /g, "-")));

/** Commands of one code word: split where the shell would start a new program. */
const commands = (text) => text.replace(/\s#\s.*$/, "").split(/\s*(?:&&|\|\||;|\|)\s*/).map((c) => c.replace(/^(?:[A-Z][A-Z0-9_]*=(?:"[^"]*"|'[^']*'|\$\([^)]*\)|<[^>]*>|\S+)\s+)+/, ""));

const BINS = { tsx: "tsx", wrangler: "wrangler", vitest: "vitest", playwright: "@playwright/test", next: "next", "opennextjs-cloudflare": "@opennextjs/cloudflare", eslint: "eslint", tsc: "typescript" };

export function checkDocuments(checkout) {
  const { files, read, words, testWords, testNames, flat, root } = checkout;
  const problems = [];
  const report = [];
  const set = new Set(files);
  const wordList = [...words];
  const asked = new Map();
  const found = new Map();
  const migrations = JSON.parse(read("db/operations/migration-order.json")).order.map((o) => o.file);
  const numbers = [...new Set(migrations.map((f) => f.slice(0, 4)))];
  const triggers = findTriggers(root).map((t) => ({ file: t.file, cron: / timer (\S+ \S+ \S+ \S+ \S+)$/.exec(t.id)?.[1] })).filter((t) => t.cron);
  const workflowNames = files.filter((f) => /\.github\/workflows\/|alarm-repository\/.*\.yml$/.test(f)).map((f) => /^name:\s*["']?(.*?)["']?\s*$/m.exec(read(f))?.[1]).filter(Boolean);
  const workers = files.filter((f) => /(^|\/)wrangler[^/]*\.jsonc$/.test(f)).map((f) => /"name":\s*"([^"]+)"/.exec(read(f))?.[1]);
  const scripts = JSON.parse(read("package.json"));
  const used = new Set();
  const notHere = (doc, text) => NOT_HERE.some((r, i) => {
    const hit = (!r.docs || r.docs.includes(doc)) && (typeof r.what === "string" ? r.what === text : r.what.test(text));
    if (hit) used.add(i);
    return hit;
  });
  const once = (memory, key, work) => { if (!memory.has(key)) memory.set(key, work()); return memory.get(key); };
  const exists = (name, doc) => once(asked, `${path.posix.dirname(doc)} ${name}`, () => {
    const bare = name.replace(/^\.\//, "").replace(/:\d[\d,:-]*$/, "").replace(/\/$/, "");
    if (set.has(bare) || files.some((f) => f.startsWith(`${bare}/`))) return true;
    const near = path.posix.join(path.posix.dirname(doc), bare);
    if (set.has(near)) return true;
    const re = pattern(bare);
    return files.some((f) => re.test(f));
  });
  const sqlNames = (file, seen = new Set()) => {
    if (seen.has(file) || !set.has(file)) return "";
    seen.add(file);
    const text = read(file);
    return text + [...text.matchAll(/^\\ir\s+(\S+)/gm)].map((m) => sqlNames(path.posix.join(path.posix.dirname(file), m[1]), seen)).join("\n");
  };

  for (const doc of documents(files)) {
    const text = read(doc);
    const lines = text.split("\n");
    let compared = 0;
    const open = [];
    const say = (line, what) => { problems.push(`${doc}:${line}: ${what}`); };
    const test = (line, ok, name, what) => { compared += 1; if (!ok && !notHere(doc, name)) say(line, what); };

    // 1. Links between documents, with their section.
    for (const m of text.matchAll(/\]\((?!https?:|mailto:)([^)\s#]*)(?:#([^)\s]+))?\)/g)) {
      const line = text.slice(0, m.index).split("\n").length;
      const target = m[1] ? path.posix.join(path.posix.dirname(doc), decodeURI(m[1])).replace(/\/$/, "") : doc;
      const there = set.has(target) || files.some((f) => f.startsWith(`${target}/`));
      test(line, there, m[1], `the link ${m[1]} leads nowhere`);
      if (there && m[2] && /\.md$/.test(target)) test(line, anchors(read(target)).has(decodeURIComponent(m[2])), `#${m[2]}`, `${target} has no section #${m[2]}`);
    }

    // 2. Every code word, by what it is.
    for (const word of codeWords(text)) {
      const { text: w, line } = word;
      const before = compared;
      const only = w.replace(/:\d[\d,:-]*$/, "");
      if (!/\s/.test(w) && !/^(https?:|\/|~|\$|@\/|node_modules|dist\/|\.open-next|\.next|\.wrangler|\.\.\/)/.test(w) && (TOP.test(only) || FILE.test(only)) && !/^\.[a-z]+$/.test(only)) {
        test(line, exists(w, doc), w, `the file ${w} is not here`);
        if (w !== only && exists(w, doc)) test(line, false, w, `${w}: a line number moves with every change, name the function or the rule instead`);
      }
      // Names of settings and constants. `_DAY` stands for the end of a longer name.
      for (const m of w.matchAll(/(?<![\w<$%])_?[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+_?(?![\w>]|\.md)/g)) {
        const tail = m[0].startsWith("_") || m[0].endsWith("_") || w[m.index + m[0].length] === "*";
        const known = tail ? wordList.some((k) => (m[0].startsWith("_") ? k.endsWith(m[0]) : k.startsWith(m[0]))) : words.has(m[0]) || testNames.has(m[0]);
        test(line, known, m[0], `the name ${m[0]} does not occur in the code`);
      }
      // Addresses of the server.
      for (const m of w.matchAll(/(?:\b(GET|POST|HEAD|DELETE|PUT)\s+(?:<[^>]*>|https?:\/\/[^/\s]+)?)?(?:(?<![\w.])|(?<=\$H))(\/api\/[a-z/-]*[a-z])(?![\w*])/g)) {
        const route = `src/app${m[2]}/route.ts`;
        const there = set.has(route) || files.some((f) => f.startsWith(`src/app${m[2]}/`));
        test(line, there, m[2], `the address ${m[2]} does not exist`);
        if (m[1] && set.has(route)) test(line, new RegExp(`export\\s+(?:async\\s+)?(?:function|const)\\s+(?:${m[1]}${m[1] === "HEAD" ? "|GET" : ""})\\b|export\\s*\\{[^}]*\\b${m[1]}\\b`).test(read(route)), `${m[1]} ${m[2]}`, `${m[2]} does not answer ${m[1]}`);
      }
      // Times of timers, and of the file named beside them.
      for (const m of w.matchAll(/(?<![\w*/])(?:[\d*][\d*/,-]*\s){4}[\d*][\d*/,-]*(?![\w*/])/g)) {
        const mine = triggers.filter((t) => t.cron === m[0]);
        const beside = triggers.filter((t) => namesFile(lines[line - 1], t.file));
        test(line, mine.length && (!beside.length || beside.some((t) => t.cron === m[0])), m[0], `no ${beside.length ? "timer beside it" : "timer"} runs at ${m[0]}`);
      }
      // Commands.
      for (const c of commands(w)) {
        // A pattern for commands written in documents, nothing is run here. `[p]ython3` matches the same word; test-python-isolation.py looks for real calls.
        const script = /^(?:node|[p]ython3|bash|sh|(?:pnpm exec )?tsx)((?:\s+(?:-[A-Za-z]+|--import tsx|--import=tsx))*)\s+((?:\.\/)?[\w./@[\]-]+\.(?:mjs|cjs|js|ts|py|sh))\b(.*)$/.exec(c) ?? (/^(?:scripts|\.github)\/[\w./-]+\.(?:sh|py|mjs)(?:\s|$)/.test(c) ? [c, "", c.split(/\s/)[0], c.slice(c.split(/\s/)[0].length)] : null);
        if (script) {
          const file = script[2].replace(/^\.\//, "");
          test(line, set.has(file), file, `the program ${file} is not here`);
          if (set.has(file)) for (const f of (script[3] ?? "").matchAll(/(?<=[\s[(])--[a-z][a-z\d-]+/g)) test(line, new RegExp(`(?<![\\w-])${f[0]}(?![\\w-])`).test(read(file)), f[0], `${file} knows no option ${f[0]}`);
        }
        const p = /^pnpm\s+(exec\s+)?([\w:@/.-]+)(.*)$/.exec(c);
        if (p && p[1]) test(line, Boolean({ ...scripts.dependencies, ...scripts.devDependencies }[BINS[p[2]] ?? p[2]]), p[2], `the program ${p[2]} is not among the packages`);
        else if (p && !/^(install|exec|why|outdated|audit|add|dlx|-)/.test(p[2])) test(line, p[2] in scripts.scripts, p[2], `package.json has no command ${p[2]}`);
        const wrangler = /\bwrangler\b(.*)$/.exec(c)?.[1];
        for (const f of c.matchAll(/\s--config[ =]([\w./-]+\.\w+)/g)) test(line, exists(f[1], doc), f[1], `the file ${f[1]} is not here`);
        const named = wrangler && (/--name[ =]([\w-]+)/.exec(wrangler) ?? /\btail ([\w-]+)/.exec(wrangler))?.[1];
        if (named) test(line, workers.includes(named), named, `no Worker file names ${named}`);
        const sql = /\bpsql\b.*--file[ =]("?)((?:db|scripts)\/[\w./-]+\.sql)\1/.exec(c);
        if (sql && set.has(sql[2])) for (const v of c.matchAll(/--set=([a-z_0-9]+)=/g)) if (v[1] !== "ON_ERROR_STOP") test(line, new RegExp(`:\\{?\\??['"]?${v[1]}\\b|\\b${v[1]}\\b`).test(sqlNames(sql[2])), v[1], `${sql[2]} takes no setting ${v[1]}`);
        for (const f of c.matchAll(/(?<![\w./<-])((?:\.github|src|docs|scripts|tests|e2e|db|workers|messages|netlify)\/[\w./@[\]*-]*\.(?:tsx?|[cm]?js|py|sh|sql|ya?ml|jsonc?|md|txt))\b/g)) if (/\s/.test(w)) test(line, exists(f[1], doc), f[1], `the file ${f[1]} is not here`);
      }
      // Names inside a database statement and the fields of an answer.
      if (/\b(SELECT|UPDATE|DELETE FROM|WHERE|GRANT|ALTER|INSERT INTO|ORDER BY|DROP|CREATE)\b/.test(w) && !/^(node|pnpm|git) /.test(w)) {
        for (const m of w.replace(/--\s.*$/, "").replace(/<[^>]*>/g, "").matchAll(/(?<![\w<@/.-])(?:[a-z]\w*\.)?([a-z][a-z0-9]*(?:_[a-z0-9]+)+)(?![\w>])/g)) {
          if (!/^pg_/.test(m[1])) test(line, words.has(m[1]) || SQL_ITSELF.has(m[1]), m[1], `the name ${m[1]} in a database statement does not occur in the code`);
        }
      }
      if (/\{\s*"/.test(w)) for (const m of w.matchAll(/"([a-zA-Z]\w*)"\s*:/g)) test(line, words.has(m[1]), m[1], `the field ${m[1]} does not occur in the code`);
      // A single identifier: a table, a function, a column, a field of an answer.
      const id = /^([a-z][a-z0-9]*(?:_[a-z0-9]+)+|[a-z]+(?:[A-Z][a-z0-9]+)+)(?:\([^)]*\))?$/.exec(w)?.[1];
      if (id && compared === before) test(line, words.has(id) || testWords.has(id), id, `the name ${id} does not occur in the code`);
      if (compared === before) { if (once(found, w, () => flat.includes(w))) compared += 1; else open.push({ line, text: w }); }
    }

    // Names and addresses written without code marks, and places given by a line number.
    const prose = text.replace(/^(```|~~~)[\s\S]*?^\1/gm, blank).replace(/(?<!`)(`+)(?!`)[\s\S]*?[^`]\1(?!`)/g, blank).replace(/\]\([^)]*\)|https?:\/\/\S+/g, blank);
    const at = (m) => text.slice(0, m.index).split("\n").length;
    for (const m of prose.matchAll(/(?<![\w<$%/*-])[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+(?![\w>*]|\.md)/g)) test(at(m), words.has(m[0]) || testNames.has(m[0]), m[0], `the name ${m[0]} does not occur in the code`);
    for (const m of prose.matchAll(/(?<![\w./])\/api\/[a-z/-]*[a-z](?![\w*])/g)) test(at(m), files.some((f) => f.startsWith(`src/app${m[0]}/`)), m[0], `the address ${m[0]} does not exist`);
    for (const m of text.matchAll(/`:\d[\d,-]*`|\bat :\d+|(?<=\.(?:tsx?|mjs|js|py|sh|sql|ya?ml)`?,? \(?)lines? \d+/g)) test(at(m), false, m[0], `${m[0]}: a line number moves with every change, name the function or the rule instead`);

    // 3. Migrations: every number exists; an arrow goes on in the order of the repository, or is a listed repeat.
    for (const m of text.matchAll(/(?<![\w.:/-])`?(00\d\d)`?(?![\d.:-])/g)) test(text.slice(0, m.index).split("\n").length, numbers.includes(m[1]), m[1], `there is no migration ${m[1]}`);
    for (const m of text.matchAll(/`?00\d\d`?(?:\s*(?:→|->)\s*`?00\d\d`?)+(\s*→\s*(?:site kodu|site code))?/g)) {
      const chain = m[0].match(/00\d\d/g);
      const at = text.slice(0, m.index).split("\n").length;
      const asked = numbers.slice(numbers.indexOf(chain[0]), numbers.indexOf(chain.at(-1)) + 1);
      // `0020` and the ones it undoes: the first one is run again, then all behind it in their order (migration-order.json, `rerun`).
      const part = chain[0] === "0020" && chain[1] === "0017" ? chain.slice(1) : chain;
      const rising = part.every((n, i) => !i || numbers.indexOf(n) > numbers.indexOf(part[i - 1]));
      test(at, rising, chain.join(" → "), `the order ${chain.join(" → ")} is not the order of the repository`);
      if (m[1]) test(at, rising && chain.length === asked.length && chain.at(-1) === numbers.at(-1), `${chain.join(" → ")} → code`, `the order up to the site's code leaves out ${numbers.slice(numbers.indexOf(chain[0])).filter((n) => !chain.includes(n)).join(", ")}`);
    }

    // 4. Names of workflows a person presses.
    for (const m of text.matchAll(/["“]([^"”\n]{4,90})["”](?:\s*\([^)]*\))?\s*(?:,|>|→)\s*Run workflow/g)) test(text.slice(0, m.index).split("\n").length, workflowNames.some((n) => n === m[1] || n.startsWith(`${m[1]} (`)), m[1], `no workflow is called "${m[1]}"`);

    // 5. Figures.
    const bound = [];
    for (const fact of FACTS) {
      for (const [where, re] of fact.docs) {
        if (where !== doc) continue;
        const hits = [...text.matchAll(new RegExp(re.source, `${re.flags.replace("g", "")}g`))];
        let want;
        try { want = String(fact.value(checkout)); } catch (error) { say(1, `${fact.name}: ${error.message}`); continue; }
        if (!hits.length) say(1, `${fact.name}: the sentence that says it was not found; it must be ${want}`);
        for (const hit of hits) {
          compared += 1;
          bound.push([hit.index, hit.index + hit[0].length]);
          const said = plainNumber(hit[1]);
          if (said !== want) say(text.slice(0, hit.index).split("\n").length, `${fact.name}: the document says ${said}, the code ${want}`);
        }
      }
    }
    const figures = [...text.matchAll(FIGURE)].filter((m) => !bound.some(([a, b]) => m.index >= a - 1 && m.index < b));
    report.push({ doc, compared, open, figures: figures.map((m) => ({ line: text.slice(0, m.index).split("\n").length, text: m[0] })) });
  }

  // 6. Lists that stand in a document and in the code.
  for (const list of SAME_LISTS) {
    let differences;
    try { differences = list.differences(checkout); } catch (error) { differences = [error.message]; }
    for (const p of differences) problems.push(`${list.doc}: ${list.name}: ${p}`);
  }
  for (const doc of new Set(FACTS.flatMap((f) => f.docs.map(([where]) => where)))) if (!set.has(doc)) problems.push(`${doc}: the document is gone, its figures are not compared`);

  // 7. The other direction: what the code has and no document of the operation names.
  const operation = documents(files).filter((d) => /^docs\/|^README\.md$/.test(d)).map(read).join("\n");
  const told = (name) => new RegExp(`(?<![\\w])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w])`).test(operation);
  const need = [
    ...new Set(SETTINGS.map((r) => r.name)), ...numbers.slice(numbers.indexOf("0004")), ...workers, ...new Set(triggers.map((t) => path.posix.basename(t.file)).filter((f) => !/^wrangler/.test(f))),
    ...files.filter((f) => /^src\/app\/api\/.*route\.ts$/.test(f)).map((f) => f.slice(7, -9)),
  ];
  for (const name of need) if (!told(name) && !notHere("", name)) problems.push(`docs: nothing says a word about ${name}`);

  NOT_HERE.forEach((r, i) => { if (!used.has(i)) problems.push(`scripts/ops/doc-check-list.mjs: the exception ${r.what} is not needed any more`); });
  return { problems, report };
}

/** Taken out without moving a line or a place. */
const blank = (m) => m.replace(/[^\n]/g, " ");

/** Columns and functions of PostgreSQL's own catalog. */
const SQL_ITSELF = new Set(["admin_option", "inherit_option", "set_option", "xact_start", "has_schema_privilege", "default_transaction_read_only", "password_encryption", "query_start", "backend_type", "application_name", "statement_timeout", "lock_timeout", "current_database", "set_config"]);

const WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, iki: 2, üç: 3, dört: 4, beş: 5, yedi: 7, sekiz: 8, dokuz: 9, on: 10 };
const plainNumber = (text) => { const t = String(text).trim(); return String(WORDS[t.toLowerCase()] ?? (/^\d{1,3}([.,]\d{3})+$/.test(t) ? t.replace(/[.,]/g, "") : t)); };

/** Always printed: what a green answer does not say. */
export const NOT_COMPARED = [
  "sentences: whether an explanation in words is right, only names and figures in it",
  "code words and figures counted below as open: `--open` names each one with its line",
  "inside a compared code word: the value given to a setting (`NAME=value`), and the options of programs that are not ours (pnpm, wrangler, psql, git)",
  "the words under \"What it does\" in docs/operations/settings.md, and a version, time or number without a unit that has no row in doc-check-list.mjs",
  "the state of the older published version in the table of docs/operations/runbook.md, section 6",
  "anything outside this checkout: panels of the hosts, secrets, quotas, DNS, the mail provider, the stores, the published site",
  "docs/arsiv, docs/superpowers and docs/yula-execution: records of their time",
];

function main(args) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  if (args.length > 1 || (args[0] && args[0] !== "--open")) { console.error("usage: node scripts/ops/doc-check.mjs [--open]"); return 2; }
  const { problems, report } = checkDocuments(readCheckout(root));
  console.log("compared  open words  open figures  document");
  for (const r of report) {
    console.log(`${String(r.compared).padStart(8)}  ${String(r.open.length).padStart(10)}  ${String(r.figures.length).padStart(12)}  ${r.doc}`);
    if (args[0]) for (const o of [...r.open, ...r.figures].sort((a, b) => a.line - b.line)) console.log(`${" ".repeat(36)}:${o.line} ${o.text.slice(0, 110)}`);
  }
  console.log("\nNot compared:");
  for (const n of NOT_COMPARED) console.log(`  - ${n}`);
  for (const p of problems) console.error(`  x ${p}`);
  const sum = (k) => report.reduce((n, r) => n + (Array.isArray(r[k]) ? r[k].length : r[k]), 0);
  console.log(`\n${problems.length ? `RED (${problems.length})` : "NO DIFFERENCE"} · ${report.length} documents · ${sum("compared")} compared · open: ${sum("open")} words, ${sum("figures")} figures`);
  return problems.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) process.exit(main(process.argv.slice(2)));
