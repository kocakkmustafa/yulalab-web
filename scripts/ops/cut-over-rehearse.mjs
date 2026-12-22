#!/usr/bin/env node
/**
 * YL-045: dry run of cut-over-check.mjs with made-up settings, in a throwaway copy of this checkout. One complete
 * candidate must be GREEN; then every fault goes in alone and must be RED for its own reason and for no other.
 * No network, no real setting, nothing in this checkout changes.
 *   node scripts/ops/cut-over-rehearse.mjs
 */
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { WRAPPED_WORKER } from "../cloudflare-answer-rules.mjs";
import { PROFILES } from "../cloudflare-profile.mjs";
import { checkCandidate, namesRead, rowsFor } from "./cut-over-check.mjs";
import { SETTINGS, SHEET_PLACES, WORDS } from "./cut-over-list.mjs";

const SOURCE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SWITCH = "src/data/privacy-notice-switch.ts";
const FACTS = "src/data/privacy-facts.ts";
const FILE = PROFILES.production.file;
const CONTACT = ".open-next/assets/en/contact.html";
const SERVER = ".open-next/server-functions/default/.next/required-server-files.json";
const PARTS = ["src", "messages", "workers", "netlify", ".github/workflows", "scripts/ops", "netlify.toml", "wrangler.jsonc", FILE, "next.config.mjs", "pnpm-lock.yaml"];

/** A copy of this checkout as it has to be on the day. The privacy text itself is not written: only its switch. */
export function makeCandidate() {
  const root = mkdtempSync(path.join(realpathSync(tmpdir()), "yl045-"));
  const at = (f) => path.join(root, f);
  const write = (f, text) => { mkdirSync(path.dirname(at(f)), { recursive: true }); writeFileSync(at(f), text); };
  const edit = (f, change) => writeFileSync(at(f), change(readFileSync(at(f), "utf8")));
  for (const f of PARTS) cpSync(path.join(SOURCE, f), at(f), { recursive: true });

  const lines = SETTINGS.filter((r) => r.place === "file").map((r) => `    "${r.name}": "${r.day}",\n`).join("");
  edit(FILE, (s) => s.replace(/("vars": \{\n)[\s\S]*?(\s*"LIFEOS_DEMO_ENABLED")/, (_, open, rest) => `${open}${lines}${rest}`));
  write(SWITCH, 'export const PRIVACY_NOTICE_LIVE: boolean = true;\nexport const NEXT_NOTICE_VERSION: string | null = "2000-01-01";\n');
  write(FACTS, 'export const PRIVACY_RECIPIENTS = { host: "Cloudflare", database: "Example" };\n');
  edit("src/server/mail-identity.ts", (s) => s.replace('fromName: "YULALAB"', 'fromName: "Yula Lab"'));
  const texts = readdirSync(at("messages")).filter((f) => f.endsWith(".json")).map((f) => `messages/${f}`);
  for (const f of ["src/app/[locale]/privacy/motion/page.tsx", ...texts]) edit(f, (s) => s.replaceAll("Netlify", "Cloudflare"));

  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args],
    { cwd: root, encoding: "utf8", env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"))) }).trim();
  write(".gitignore", ".open-next/\n/node_modules/\n");
  write("node_modules/.pnpm/lock.yaml", readFileSync(at("pnpm-lock.yaml"), "utf8"));
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-q", "-m", "candidate");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  writeBuild(write, git("rev-parse", "HEAD"));
  return root;
}

/** The parts of a finished build that the check reads, in the places where the real one puts them. */
function writeBuild(write, head) {
  const next = path.dirname(SERVER);
  const html = "<html><head></head><body><main></main></body></html>";
  const form = "<html><body><form method=\"post\"></form></body></html>";
  const cache = ".open-next/cache/b1/route-cache";
  write(`${next}/BUILD_ID`, "b1");
  write(SERVER, JSON.stringify({ config: { env: { NEXT_PUBLIC_W8_EXPERIENCE: "1", YULA_BUILD_SHA: head } } }));
  write(`${next}/routes-manifest.json`, JSON.stringify({ headers: [{ source: "/:path*", headers: [{ key: "X-A", value: "1" }] }] }));
  write(".open-next/worker.js", `${WRAPPED_WORKER}\n{ "X-A": "1" }\n`);
  write(".open-next/site-worker.js", "export default {};\n");
  write(".open-next/answer-rules.mjs", readFileSync(path.join(SOURCE, "scripts/cloudflare-answer-rules.mjs"), "utf8"));
  write(".open-next/cloudflare/next-env.mjs", "export const production = {};\nexport const development = {};\nexport const test = {};\n");
  write(".open-next/assets/_headers", "/*\n  X-A: 1\n");
  write(".open-next/assets/en.html", html);
  write(`${cache}/APP_PAGE/h0/$/tr.cache`, JSON.stringify({ type: "app", html }));
  write(`${cache}/APP_ROUTE/h1/$/robots.txt.cache`, JSON.stringify({ type: "route", body: "User-Agent: *\nAllow: /\nSitemap: https://yulalab.com/sitemap.xml\n" }));
  for (const [i, page] of ["contact", "consulting", "studio", "delete-account/lifeos", "delete-account/motion"].entries()) {
    write(`.open-next/assets/en/${page}.html`, form);
    write(`${cache}/APP_PAGE/p${i}/$/tr/${page}.cache`, JSON.stringify({ type: "app", html: form }));
  }
}

/** A sheet on which everything is as the day needs it. */
export function goodSheet(root, moment = "before") {
  const rows = rowsFor(namesRead(root));
  const state = (r) => {
    const day = typeof r.day === "string" ? r.day : r.day[moment];
    return day === "either" ? WORDS[r.kind][0] : day;
  };
  const part = (place) => Object.fromEntries(rows.filter((r) => r.place === place).map((r) => [r.name, state(r)]));
  return { moment, ...Object.fromEntries(SHEET_PLACES.map((place) => [place, part(place)])) };
}

const swap = (from, to) => (s) => s.replace(from, to);
const inFile = (file, change, ...only) => ({ file, change, only });
const setting = (name, value, ...only) =>
  inFile(FILE, (s) => s.replace(new RegExp(`"${name}": "[^"]*"`), `"${name}": "${value}"`), new RegExp(`^file ${name}: `), ...only);
const onSheet = (place, name, value, ...only) => ({ place, name, value, only: [new RegExp(`^${place} ${name}: `), ...only] });
const NOTICE = [/^code: the privacy notice is/, /without the privacy notice$/];

/** fault -> what is changed, and the only reasons that may be given for it. */
export const FAULTS = {
  // Contradictions
  "forms on without the privacy notice": inFile(SWITCH, swap("= true", "= false"), ...NOTICE),
  "privacy notice without a date": inFile(SWITCH, swap('"2000-01-01"', "null"), ...NOTICE),
  "privacy notice not in the checkout": inFile(SWITCH, null, ...NOTICE),
  "privacy notice names another host": inFile(FACTS, swap("Cloudflare", "Example"), /does not name Cloudflare/),
  "privacy notice without the database provider": inFile(FACTS, swap('"Example"', "null"), /provider of the database/),
  "mail code expects another sender name": inFile("src/server/mail-identity.ts", swap('fromName: "Yula Lab"', 'fromName: "YULALAB"'), /does not expect the sender name/, /mail on without the sender name/),
  "mail on, sender name missing": inFile(FILE, swap(/.*"YULA_FROM_NAME".*\n/, ""), /^file YULA_FROM_NAME: NOT STATED/, /mail on without the sender name/),
  "mail on, another sender name": setting("YULA_FROM_NAME", "YULALAB", /YULA_FROM_NAME holds a value/, /mail on without the sender name/),
  "automatic deletion on": setting("YULA_PURGE_ENABLED", "1", /YULA_PURGE_ENABLED holds a value/, /automatic deletion on$/),
  "deletion access on the site": onSheet("site", "CRON_SECRET", "there", /access that can delete/),
  "deletion timer open without the founder's word": onSheet("purge", "YULA_PURGE_ENABLED", "on", /without the founder's word/),
  "deletion timer not deployed": onSheet("purge", "YULA_DATABASE_SCHEMA", "missing"),
  "no deletion timer prepared": inFile("workers/purge/wrangler.jsonc", null, /^deletion timer: MISSING/, /purge\/wrangler\.jsonc .* not in the checkout/),
  "deletion timer without its hour": inFile("workers/purge/wrangler.jsonc", swap('"0 1 * * *"', ""), /^deletion timer: MISSING/, /purge\/wrangler\.jsonc .* not in the checkout/),
  "deletion timer switched on in its file": inFile("workers/purge/wrangler.jsonc", swap('"keep_vars"', '"vars": { "YULA_PURGE_ENABLED": "1" },\n  "keep_vars"'), /a value lies in its file/),
  "deletion timer with an address": inFile("workers/purge/wrangler.jsonc", swap('"workers_dev": false', '"workers_dev": true'), /reached from outside/),
  "automatic deletion on at the old host": onSheet("old", "YULA_PURGE_ENABLED", "on", /deletion on at the old host/),
  "forms on without the check against robots": setting("ALTCHA_ENABLED", "0", /forms on without ALTCHA_ENABLED/),
  "check against robots without its key": onSheet("site", "ALTCHA_HMAC_KEY", "missing", /without its key/),
  "forms on without the request limit": setting("REQUEST_GATE_ENABLED", "0", /forms on without REQUEST_GATE_ENABLED/),
  "studio on, the other forms off": setting("LEADS_ENABLED", "0", /studio form on while/),
  "forms on without mail": onSheet("site", "SENDGRID_API_KEY", "missing", /forms on without mail/),
  "visit count on": setting("NEXT_PUBLIC_ATTRIBUTION_ENABLED", "1"),
  "speed measurement on": setting("NEXT_PUBLIC_FIELD_SPEED_ENABLED", "1"),
  "error reports on": setting("ERROR_REPORTS_ENABLED", "1"),
  "old host can start mail runs on the new site": onSheet("old", "MAIL_CRON_SECRET", "same", /two timers/),
  "mail timer open before the move": onSheet("trigger", "LEADS_ENABLED", "on", /before the move/),
  // Missing, unknown, misspelled
  "switch missing in the file": inFile(FILE, swap(/.*"STUDIO_ENABLED".*\n/, ""), /^file STUDIO_ENABLED: NOT STATED/),
  "switch misspelled in the file": inFile(FILE, swap('"STUDIO_ENABLED"', '"STUDIO_ENABLE"'), /^file STUDIO_ENABLED: NOT STATED/, /close to STUDIO_ENABLED/, /"vars" must be/),
  "switch written twice in the file": inFile(FILE, swap(/(.*"LEADS_ENABLED".*\n)/, "$1$1"), /LEADS_ENABLED is written twice/),
  "switch with a value the code does not know": setting("LEADS_ENABLED", "true", /LEADS_ENABLED holds a value/),
  "secret not stated": onSheet("site", "YULA_HEALTH_SECRET", undefined),
  "secret misspelled": { ...onSheet("site", "SENDGRID_API_KEY", undefined, /close to SENDGRID_API_KEY/, /forms on without mail/), extra: { SENDGRID_APIKEY: "there" } },
  "unknown name": { ...onSheet("site", "YULA_HEALTH_SECRET", "there", /unknown name under "site"$/), extra: { SOMETHING_ELSE_ENTIRELY: "there" } },
  "a value instead of a state": onSheet("site", "SENDGRID_API_KEY", "made-up-value-7f3", /must be one of there, missing/, /forms on without mail/),
  "moment not stated": { moment: "?", only: [/"moment" must be/] },
  "the code reads a new setting": inFile("src/server/purge-switch.ts", (s) => `${s}\nexport const x = process.env.YULA_BRAND_NEW;\n`, /YULA_BRAND_NEW, which is not on the list/),
  "a new timer": inFile(".github/workflows/ci.yml", swap(/^( *)push:/m, "$1schedule:\n$1- cron: '5 5 * * *'\n$1push:"), /timer 5 5 \* \* \* is not on the list/),
  "a public text names the old host": inFile("messages/en.json", swap(/": "/, '": "Netlify '), /public text\(s\) name the old host, first messages\/en\.json/),
  // The finished build
  "no build": { ...inFile(".open-next/worker.js", null, /^build: missing/), build: true },
  "3D opening off in the build": { ...inFile(SERVER, swap('EXPERIENCE":"1"', 'EXPERIENCE":"0"'), /3D opening is off/), build: true },
  "page made without its form": { ...inFile(CONTACT, swap(/<form.*<\/form>/, ""), /en\/contact was made without its form/), build: true },
  "built page names the old host": { ...inFile(CONTACT, swap("<form", "Netlify, Inc.<form"), /name the old host, first en\/contact/), build: true },
  "build of another commit": { ...inFile(SERVER, swap(/"YULA_BUILD_SHA":"./, '"YULA_BUILD_SHA":"x'), /not made from the checked-out commit/), build: true },
};

/** The reasons given for one fault. The candidate is put back afterwards. */
export function withFault(root, fault) {
  const sheet = goodSheet(root);
  if (fault.moment) sheet.moment = fault.moment;
  if (fault.place) sheet[fault.place] = { ...sheet[fault.place], [fault.name]: fault.value, ...fault.extra };
  const target = fault.file && path.join(root, fault.file);
  const before = target && readFileSync(target, "utf8");
  try {
    if (target && fault.change === null) rmSync(target);
    else if (target) {
      const after = fault.change(before);
      if (after === before) throw new Error(`the fault changed nothing in ${fault.file}`);
      writeFileSync(target, after);
    }
    return checkCandidate(root, JSON.stringify(sheet, null, 1), { build: Boolean(fault.build) }).red;
  } finally {
    if (target) writeFileSync(target, before);
  }
}

/** Empty = red, for its own reasons only. */
export function judgeFault(fault, red) {
  if (!red.length) return ["stayed green"];
  return red.filter((p) => !fault.only.some((r) => r.test(p))).map((p) => `also red for another reason: ${p}`);
}

function main() {
  const root = makeCandidate();
  let failed = 0;
  const say = (good, text, details = []) => {
    if (!good) failed += 1;
    console.log(`${good ? "ok  " : "FAIL"} ${text}`);
    for (const d of details) console.log(`       ${d}`);
  };
  try {
    for (const moment of ["before", "after"]) {
      const { red } = checkCandidate(root, JSON.stringify(goodSheet(root, moment)));
      say(!red.length, `complete candidate, ${moment} the move: ${red.length ? "RED" : "GREEN"}`, red);
    }
    for (const [name, fault] of Object.entries(FAULTS)) {
      const red = withFault(root, fault);
      const wrong = judgeFault(fault, red);
      say(!wrong.length, `${name}: ${red.length ? "RED" : "GREEN"}`, wrong.length ? wrong : red);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  console.log(`\n${Object.keys(FAULTS).length + 2} runs, ${failed} not as expected`);
  return failed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) process.exit(main());
