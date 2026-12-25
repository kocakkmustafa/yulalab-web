#!/usr/bin/env node
/**
 * YL-045: dry run of cut-over-check.mjs with made-up settings, in a throwaway copy of this checkout. One complete
 * candidate must be GREEN; then every fault goes in alone and must be RED for its own reason and for no other.
 * No network, no real setting, nothing in this checkout changes.
 *   node scripts/ops/cut-over-rehearse.mjs
 */
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { WRAPPED_WORKER } from "../cloudflare-answer-rules.mjs";
import { writeSampleServer } from "../cloudflare-late-server.mjs";
import { makePrivatePages, PRIVATE_CALL, writePrivatePages } from "../cloudflare-private-pages.mjs";
import { STATIC_ANSWERS } from "../cloudflare-static-answers.mjs";
import { buildRecord, PROFILES, readProfile, RECORD } from "../cloudflare-profile.mjs";
import { listTurkishPages, plainPrerender, writeReadyFiles } from "../cloudflare-static-config.mjs";
import { SOURCE_PAGE, writeUnknownPages } from "../cloudflare-unknown-address.mjs";
import { listTurkishAddresses, NAMES, turkishAddresses, writeTurkishAddresses } from "../cloudflare-turkish-address.mjs";
import { CONTACT_PAGE, DELETION_FORMS, TURKISH_STATIC_PAGES } from "../cloudflare-turkish-pages.mjs";
import { checkCandidate, FORM_PAGES, languages, namesRead, rowsFor } from "./cut-over-check.mjs";
import { SETTINGS, SHEET_PLACES, WORDS } from "./cut-over-list.mjs";

const SOURCE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SWITCH = "src/data/privacy-notice-switch.ts";
const FACTS = "src/data/privacy-facts.ts";
const SENDER = "src/data/mail-provider-switch.ts";
const PLACES = "src/data/legal-places.ts";
const FILE = PROFILES.production.file;
const MAIL_TIMER = "workers/mail-trigger/wrangler.jsonc";
const CONTACT = ".open-next/assets/en/contact.html";
const SERVER = ".open-next/server-functions/default/.next/required-server-files.json";
const PARTS = ["src", "messages", "public/manifest.webmanifest", "public/portfolio-registry.json", "workers", "netlify", ".github/workflows", "scripts/ops", "netlify.toml", "wrangler.jsonc", FILE, "next.config.mjs", "pnpm-lock.yaml"];

/**
 * A copy of this checkout as it has to be on the day. The privacy text itself is not written: only its switch. What the checkout
 * already holds of the day is written over, so the rehearsal is the same before and on it.
 * @param {"sendgrid" | "google"} [sender] the faults below are those of a candidate with the first
 */
export function makeCandidate(sender = "sendgrid") {
  const root = mkdtempSync(path.join(realpathSync(tmpdir()), "yl045-"));
  const at = (f) => path.join(root, f);
  const write = (f, text) => { mkdirSync(path.dirname(at(f)), { recursive: true }); writeFileSync(at(f), text); };
  const edit = (f, change) => writeFileSync(at(f), change(readFileSync(at(f), "utf8")));
  for (const f of PARTS) cpSync(path.join(SOURCE, f), at(f), { recursive: true });

  const lines = SETTINGS.filter((r) => r.place === "file").map((r) => `    "${r.name}": "${r.day}",\n`).join("");
  edit(FILE, (s) => s.replace(/("vars": \{\n)[\s\S]*?(\s*"LIFEOS_DEMO_ENABLED")/, (_, open, rest) => `${open}${lines}${rest}`));
  write(SWITCH, 'export const PRIVACY_NOTICE_LIVE: boolean = true;\nexport const NEXT_NOTICE_VERSION: string | null = "2000-01-01";\n');
  const set = (f, pattern, to) => edit(f, (s) => {
    if (!pattern.test(s)) throw new Error(`the rehearsal does not find its place in ${f}`);
    return s.replace(pattern, () => to);
  });
  set(PLACES, /= \{ line1: (?:null|\{[^{}]*\}) \};/, '= { line1: { tr: "Example" } };');
  set(SENDER, /MailProvider = "\w+";/, `MailProvider = "${sender}";`);
  edit("src/server/mail-identity.ts", (s) => s.replace('fromName: "YULALAB"', 'fromName: "Yula Lab"'));

  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args],
    { cwd: root, encoding: "utf8", env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"))) }).trim();
  write(".gitignore", ".open-next/\n/node_modules/\n");
  write("node_modules/.pnpm/lock.yaml", readFileSync(at("pnpm-lock.yaml"), "utf8"));
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-q", "-m", "candidate");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  writeBuild(root, write, git("rev-parse", "HEAD"));
  return root;
}

/** The controls of LeadForm.tsx, as withoutContactForm of cloudflare-turkish-pages.mjs wants them. */
const CONTACT_FORM = '<form method="post" noValidate="" aria-busy="false" class="x"><input id="b-n" name="name" required="" maxLength="120" class="x" autoComplete="name"/>'
  + '<input id="b-e" name="email" type="email" dir="ltr" required="" maxLength="254" class="x" autoComplete="email"/><input id="b-c" name="company" maxLength="160" class="x" autoComplete="organization"/>'
  + '<select id="b-i" name="intent" class="x"><option value="product">A</option><option value="studio" selected="">B</option><option value="partnership">C</option><option value="press">D</option><option value="privacy">E</option></select><textarea id="b-m" name="message" required="" maxLength="4000" rows="6" class="x"></textarea>'
  + '<input id="b-w" name="website" tabindex="-1" autoComplete="off" value=""/><input type="checkbox" name="consent" required="" class="x"/><button type="submit" disabled="" style="x" class="x">Example</button></form>';

/** A made-up Turkish page that meets the rules of a real one; with the forms open the two deletion pages and the contact page hold their form. */
export function turkishPage(url, formsOpen) {
  const product = formsOpen && DELETION_FORMS[url];
  const form = product ? `<div class="x" data-account-deletion-request="true" data-product="${product}"><form method="post" noValidate="" class="x">`
    + '<input id="a-email" name="email" type="email" required="" maxLength="254" autoComplete="email" dir="ltr" class="x" aria-describedby="a-status"/></form></div>' : formsOpen && url === CONTACT_PAGE ? CONTACT_FORM : "";
  return `<html lang="tr"><head><title>Example</title><link rel="canonical" href="https://yulalab.com${url}"/></head><body><main><h1>Example</h1>`
    + `<p>${"Example text. ".repeat(50)}</p><a href="mailto:support@yulalab.com">support@yulalab.com</a>${form}</main></body></html>`;
}

/**
 * The Turkish files of a build, made by the steps of the real one with its rules: a page the real build would refuse
 * stops the rehearsal too. Returns what the server has for each page.
 * @param {string} out the asset folder
 * @param {boolean} formsOpen LEADS_ENABLED=1 in the build
 * @param {(url: string, formsOpen: boolean) => string} [page]
 */
export function buildTurkish(out, formsOpen, page = turkishPage) {
  const app = mkdtempSync(path.join(realpathSync(tmpdir()), "yl045-app-"));
  try {
    const urls = [...new Set([...Object.keys(TURKISH_STATIC_PAGES), ...turkishAddresses()])];
    const built = urls.map((url) => ({ url, html: page(url, formsOpen) }));
    for (const { url, html } of built) {
      const file = path.join(app, `tr${url}`);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(`${file}.html`, html);
      writeFileSync(`${file}.meta`, JSON.stringify({ headers: { "x-nextjs-prerender": "1" } }));
    }
    const pages = Object.keys(NAMES).flatMap((l) => urls.map((url) => ({ url: `/${l}${url}` })));
    writeReadyFiles(app, out, listTurkishPages(app, { formsOpen }).pages, pages, NAMES);
    writeTurkishAddresses(app, out, listTurkishAddresses(app, { pages, isPlain: plainPrerender, formsOpen }));
    return built;
  } finally {
    rmSync(app, { recursive: true, force: true });
  }
}

const LANGUAGES = ["tr", ...Object.keys(NAMES)];
const PRIVATE = await makePrivatePages(LANGUAGES);

/** The parts of a finished build that the check reads, in the places where the real one puts them. */
function writeBuild(root, write, head) {
  const next = path.dirname(SERVER);
  const html = "<html><head></head><body><main></main></body></html>";
  const form = "<html><body><form method=\"post\"></form></body></html>";
  const cache = ".open-next/cache/b1/route-cache";
  write(`${next}/BUILD_ID`, "b1");
  write(SERVER, JSON.stringify({ config: { env: { NEXT_PUBLIC_W8_EXPERIENCE: "1", NEXT_PUBLIC_JOURNEY_PAGES: "1", YULA_BUILD_SHA: head } } }));
  write(`${next}/routes-manifest.json`, JSON.stringify({ headers: [{ source: "/:path*", headers: [{ key: "X-A", value: "1" }] }] }));
  write(".open-next/worker.js", `${WRAPPED_WORKER}\n{ "X-A": "1" }\n${PRIVATE_CALL}\n`);
  writePrivatePages(path.join(root, ".open-next"), path.join(root, ".open-next/assets"), PRIVATE, LANGUAGES);
  write(".open-next/site-worker.js", "export default {};\n");
  writeSampleServer(root);
  write(".open-next/answer-rules.mjs", readFileSync(path.join(SOURCE, "scripts/cloudflare-answer-rules.mjs"), "utf8"));
  write(".open-next/cloudflare/next-env.mjs", "export const production = {};\nexport const development = {};\nexport const test = {};\n");
  write(".open-next/assets/_headers", `/*\n  X-A: 1\n${STATIC_ANSWERS.map((url) => `${url}\n  Content-Type: x\n`).join("")}`);
  write(".open-next/assets/en.html", html);
  write(`${cache}/APP_PAGE/h0/$/tr.cache`, JSON.stringify({ type: "app", html }));
  // The setting the real build gets, from the same file (productionBuildEnv).
  const turkish = buildTurkish(path.join(root, ".open-next/assets"), readProfile(root, "production").vars?.LEADS_ENABLED === "1");
  for (const [i, page] of turkish.entries()) write(`${cache}/APP_PAGE/l${i}/$/tr${page.url}.cache`, JSON.stringify({ type: "app", html: page.html }));
  // YL-091: the not-found page of each language, in the page cache and in front of the site.
  const unknown = ["tr", ...Object.keys(NAMES)].map((locale, i) => {
    const file = `${cache}/APP_PAGE/u${i}/$/${locale}/${SOURCE_PAGE}`;
    write(`${file}.cache`, JSON.stringify({ type: "app", html }));
    write(`${file}.html`, html);
    return { locale, source: path.join(root, `${file}.html`) };
  });
  writeUnknownPages(path.join(root, ".open-next"), path.join(root, ".open-next/assets"), unknown);
  const robots = "User-Agent: *\nAllow: /\nSitemap: https://yulalab.com/sitemap.xml\n";
  write(`${cache}/APP_ROUTE/h1/$/robots.txt.cache`, JSON.stringify({ type: "route", body: robots }));
  for (const url of STATIC_ANSWERS) write(`.open-next/assets${url}`, url === "/robots.txt" ? robots : "x");
  for (const l of languages(root)) {
    for (const [i, page] of FORM_PAGES.entries()) {
      if (l === "tr" && turkish.some(({ url }) => url === `/${page}`)) continue;
      if (l === "tr") write(`${cache}/APP_PAGE/p${i}/$/tr/${page}.cache`, JSON.stringify({ type: "app", html: form }));
      else write(`.open-next/assets/${l}/${page}.html`, form);
    }
  }
  // Left over from an earlier build: must not answer for this one.
  write(".open-next/cache/b0/route-cache/APP_PAGE/p1/$/tr/consulting.cache", JSON.stringify({ type: "app", html: form }));
  write(RECORD, buildRecord(root, head));
}

export const headOf = (root) => readFileSync(path.join(root, ".git/refs/heads/main"), "utf8").trim();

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
// The reasons that belong together when the notice is off.
const NOTICE = [/^code: the privacy notice is/, /without the privacy notice$/, /name the old host, first src\/app\/\[locale\]\/privacy\/motion/];

/** fault -> what is changed, and the only reasons that may be given for it. */
export const FAULTS = {
  // Contradictions
  "forms on without the privacy notice": inFile(SWITCH, swap("= true", "= false"), ...NOTICE),
  "privacy notice without a date": inFile(SWITCH, swap('"2000-01-01"', "null"), ...NOTICE),
  "privacy notice of a day that does not exist": inFile(SWITCH, swap("2000-01-01", "2000-02-30"), ...NOTICE),
  "privacy notice of a day to come": inFile(SWITCH, swap("2000-01-01", "2999-01-01"), ...NOTICE),
  "privacy notice not in the checkout": inFile(SWITCH, null, ...NOTICE),
  "privacy notice names another host": inFile(FACTS, swap("Cloudflare", "Example"), /does not name Cloudflare/),
  "privacy notice names the host by the way": inFile(FACTS, swap("Cloudflare", "Example, not Cloudflare"), /does not name Cloudflare/),
  "privacy notice with an empty database provider": inFile(FACTS, swap('database: "Supabase"', 'database: " "'), /provider of the database/),
  "privacy notice without the database provider": inFile(FACTS, swap('database: "Supabase"', "database: null"), /provider of the database/),
  "the legal texts are not ready": inFile(PLACES, swap('{ tr: "Example" }', "null"), /the legal texts are not ready/),
  "a page names the old host outside a switched text": inFile("src/app/[locale]/privacy/motion/page.tsx", swap('nextText("motion.providers", locale, ', "String("), /name the old host, first src\/app/),
  "the next text names the old host": inFile("src/data/legal-text.json", swap("Cloudflare", "Netlify"), /name the old host, first src\/data\/legal-text/),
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
  "deletion timer without its question": inFile("workers/purge/src/index.ts", swap(/ {2}if \(!purgeEnabled.*\n/, ""), /does not ask the switch first/),
  "deletion timer starts other code": inFile("workers/purge/wrangler.jsonc", swap('"main": "src/index.ts"', '"main": "src/other.ts"'), /starts other code/),
  "mail timer opened in its file": inFile(MAIL_TIMER, swap('"keep_vars"', '"vars": { "LEADS_ENABLED": "1" },\n  "keep_vars"'), /^mail timer: a value lies in its file/),
  "mail timer loses its switch with a deploy": inFile(MAIL_TIMER, swap('"keep_vars": true', '"keep_vars": false'), /^mail timer: .* would drop its switch/),
  "mail timer with an address": inFile(MAIL_TIMER, swap('"workers_dev": false', '"workers_dev": true'), /^mail timer: it could be reached/),
  "automatic deletion on at the old host": onSheet("old", "YULA_PURGE_ENABLED", "on", /deletion on at the old host/),
  "forms on without the check against robots": setting("ALTCHA_ENABLED", "0", /forms on without ALTCHA_ENABLED/),
  "check against robots without its key": onSheet("site", "ALTCHA_HMAC_KEY", "missing", /without its key/),
  "forms on without the request limit": setting("REQUEST_GATE_ENABLED", "0", /forms on without REQUEST_GATE_ENABLED/),
  "studio on, the other forms off": setting("LEADS_ENABLED", "0", /studio form on while/),
  "forms on without mail": onSheet("site", "SENDGRID_API_KEY", "missing", /forms on without mail/),
  "mail sent by Google, its key not entered": { ...onSheet("site", "MAIL_GOOGLE_KEY", "missing", /forms on without mail/), file: SENDER, change: swap('MailProvider = "sendgrid";', 'MailProvider = "google";') },
  "mail sender nobody knows": inFile(SENDER, swap('MailProvider = "sendgrid";', 'MailProvider = "pigeon";'), /switch of the mail sender names none/),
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
  "the code takes all settings at once": inFile("src/server/purge-switch.ts", (s) => `${s}\nexport const { NODE_ENV, ...rest } = process.env;\n`, /purge-switch\.ts takes all settings at once/),
  "a workflow takes all secrets at once": inFile(".github/workflows/ci.yml", (s) => `${s}\n    # end\n    env:\n      ALL: \${{ toJSON(secrets) }}\n`, /ci\.yml takes all settings at once/),
  "a file of the site names the old host": inFile("public/manifest.webmanifest", swap('"', '"x": "Netlify", "'), /public text\(s\) name the old host, first public\/manifest/),
  "a mail text names the old host": inFile("src/server/mail-templates.ts", (s) => `${s}\nexport const x = "sent by Netlify";\n`, /first src\/server\/mail-templates/),
  "profile file damaged": inFile(FILE, (s) => s.slice(0, -4), /missing or not readable/),
  "a new timer": inFile(".github/workflows/ci.yml", swap(/^( *)push:/m, "$1schedule:\n$1- cron: '5 5 * * *'\n$1push:"), /timer 5 5 \* \* \* is not on the list/),
  "a public text names the old host": inFile("messages/en.json", swap(/": "/, '": "Netlify '), /public text\(s\) name the old host, first messages\/en\.json/),
  // The finished build
  "no build": { ...inFile(".open-next/worker.js", null, /^build: missing/), build: true },
  "3D opening off in the build": { ...inFile(SERVER, swap('EXPERIENCE":"1"', 'EXPERIENCE":"0"'), /3D opening is off/), build: true },
  "build made with other settings": { ...inFile(RECORD, swap('"NEXT_PUBLIC_ATTRIBUTION_ENABLED": "0"', '"NEXT_PUBLIC_ATTRIBUTION_ENABLED": "1"'), /made with other settings/), build: true },
  "build made by hand": { ...inFile(RECORD, null, /no record of its settings/), build: true },
  "a file of the build damaged": { ...inFile(SERVER, () => "made-up-value-7f3", /could not be read$/), build: true },
  "a page of the build damaged": { ...inFile(".open-next/cache/b1/route-cache/APP_PAGE/p1/$/tr/consulting.cache", () => "made-up-value-7f3", /1 page\(s\) could not be read/), build: true },
  "Turkish page without its form, an older build had one": { ...inFile(".open-next/cache/b1/route-cache/APP_PAGE/p1/$/tr/consulting.cache", swap(/<form.*<\/form>/, ""), /tr\/consulting was made without its form/), build: true },
  "German page without its form": { ...inFile(".open-next/assets/de/contact.html", swap(/<form.*<\/form>/, ""), /de\/contact was made without its form/), build: true },
  "a commit the go did not name": { commit: "f".repeat(40), only: [/not the one named with --expect-sha/], build: true },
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
    return checkCandidate(root, JSON.stringify(sheet, null, 1), { build: Boolean(fault.build), commit: fault.commit ?? headOf(root) }).red;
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
      const { red } = checkCandidate(root, JSON.stringify(goodSheet(root, moment)), { commit: headOf(root) });
      say(!red.length, `complete candidate, ${moment} the move: ${red.length ? "RED" : "GREEN"}`, red);
    }
    const google = makeCandidate("google");
    try {
      const { red } = checkCandidate(google, JSON.stringify(goodSheet(google)), { commit: headOf(google) });
      say(!red.length, `complete candidate, mail sent by Google: ${red.length ? "RED" : "GREEN"}`, red);
    } finally {
      rmSync(google, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
    for (const [name, fault] of Object.entries(FAULTS)) {
      const red = withFault(root, fault);
      const wrong = judgeFault(fault, red);
      say(!wrong.length, `${name}: ${red.length ? "RED" : "GREEN"}`, wrong.length ? wrong : red);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  console.log(`\n${Object.keys(FAULTS).length + 3} runs, ${failed} not as expected`);
  return failed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) process.exit(main());
