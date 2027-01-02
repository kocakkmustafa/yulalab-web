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
import { LOCALE_LABELS, SUPPORTED_LOCALES } from "../../src/i18n/locales.ts";
import { copyStaticPages, listRootPages, plainPrerender, writeReadyFiles } from "../cloudflare-static-config.mjs";
import { namesWithPage, SOURCE_PAGE, writeUnknownPages } from "../cloudflare-unknown-address.mjs";
import { listRootAddresses, OTHER_LOCALES, rootAddresses } from "../cloudflare-root-address.mjs";
import { CONTACT_PAGE, DELETION_FORMS, EMPTY_CONTACT_FORM, ROOT_STATIC_PAGES } from "../cloudflare-root-pages.mjs";
import { checkCandidate, FORM_PAGES, languages, namesRead, rowsFor } from "./cut-over-check.mjs";
import { firstMoveDay, SETTINGS, SHEET_PLACES, WORDS } from "./cut-over-list.mjs";
import { sampleTermsPage } from "./terms-in-force.mjs";

const SOURCE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SWITCH = "src/data/privacy-notice-switch.ts";
const FACTS = "src/data/privacy-facts.ts";
const SENDER = "src/data/mail-provider-switch.ts";
const PLACES = "src/data/legal-places.ts";
const HOST_DAY = "src/data/host-move.ts";
const HOST_TEXT = "src/data/host-text.json";
/** Any day that is over; the check is told that it is the one meant. */
export const MOVE_DAY = "2026-12-26";
const FILE = PROFILES.production.file;
const MAIL_TIMER = "workers/mail-trigger/wrangler.jsonc";
const CONTACT = ".open-next/assets/fr/contact.html";
const SERVER = ".open-next/server-functions/default/.next/required-server-files.json";
const PARTS = ["src", "messages", "public/manifest.webmanifest", "public/portfolio-registry.json", "workers", "netlify", ".github/workflows", "scripts/ops", "netlify.toml", "wrangler.jsonc", FILE, "next.config.mjs", "pnpm-lock.yaml"];

/**
 * A copy of this checkout as it has to be on the day. The privacy text itself is not written: only its switch. What the checkout
 * already holds of the day is written over, so the rehearsal is the same before and on it.
 * @param {"sendgrid" | "google" | "ses"} [sender] the faults below are those of a candidate with the first
 * @param {"full" | "first move"} [kind]
 */
export function makeCandidate(sender = "sendgrid", kind = "full") {
  const first = kind === "first move";
  const root = mkdtempSync(path.join(realpathSync(tmpdir()), "yl045-"));
  const at = (f) => path.join(root, f);
  const write = (f, text) => { mkdirSync(path.dirname(at(f)), { recursive: true }); writeFileSync(at(f), text); };
  const edit = (f, change) => writeFileSync(at(f), change(readFileSync(at(f), "utf8")));
  for (const f of PARTS) cpSync(path.join(SOURCE, f), at(f), { recursive: true });

  // In the first move the file names only what is on: what it does not name is off.
  const lines = SETTINGS.filter((r) => r.place === "file" && (!first || r.name === "NEXT_PUBLIC_JOURNEY_PAGES")).map((r) => `    "${r.name}": "${r.day}",\n`).join("");
  edit(FILE, (s) => s.replace(/("vars": \{\n)[\s\S]*?(\s*"LIFEOS_DEMO_ENABLED")/, (_, open, rest) => `${open}${lines}${rest}`));
  // A first move has no database yet.
  if (first) edit(FILE, (s) => s.replace(/ *"hyperdrive": \[[^\]]*\],\n/, ""));
  write(SWITCH, first ? "export const PRIVACY_NOTICE_LIVE: boolean = false;\nexport const NEXT_NOTICE_VERSION: string | null = null;\n"
    : 'export const PRIVACY_NOTICE_LIVE: boolean = true;\nexport const NEXT_NOTICE_VERSION: string | null = "2000-01-01";\n');
  const set = (f, pattern, to) => edit(f, (s) => {
    if (!pattern.test(s)) throw new Error(`the rehearsal does not find its place in ${f}`);
    return s.replace(pattern, () => to);
  });
  set(HOST_DAY, /HOST_MOVE_DAY: string \| null = [^;]+;/, `HOST_MOVE_DAY: string | null = ${first ? `"${MOVE_DAY}"` : "null"};`);
  if (!first) set(PLACES, /= \{ line1: (?:null|\{[^{}]*\}) \};/, '= { line1: { tr: "Example" } };');
  set(SENDER, /MailProvider = "\w+";/, `MailProvider = "${sender}";`);
  if (!first) edit("src/server/mail-identity.ts", (s) => s.replace('fromName: "YULALAB"', 'fromName: "Yula Lab"'));

  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args],
    { cwd: root, encoding: "utf8", env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"))) }).trim();
  write(".gitignore", ".open-next/\n/node_modules/\n");
  write("node_modules/.pnpm/lock.yaml", readFileSync(at("pnpm-lock.yaml"), "utf8"));
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-q", "-m", "candidate");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  writeBuild(root, write, git("rev-parse", "HEAD"), first);
  return root;
}

/** A made-up English page that meets the rules of a real one; with the forms open the two deletion pages and the contact page hold their form. */
export function rootPage(url, formsOpen) {
  const product = formsOpen && DELETION_FORMS[url];
  const form = product ? `<div class="x" data-account-deletion-request="true" data-product="${product}"><form method="post" noValidate="" class="x">`
    + '<input id="a-email" name="email" type="email" required="" maxLength="254" autoComplete="email" dir="ltr" class="x" aria-describedby="a-status"/></form></div>' : formsOpen && url === CONTACT_PAGE ? EMPTY_CONTACT_FORM : "";
  const head = `<html lang="en"><head><title>Example</title><link rel="canonical" href="https://yulalab.com${url}"/></head><body>`;
  if (url === "/terms") return `${head}${sampleTermsPage("en").replace("<p>", "<h1>").replace("</p>", "</h1>")}</body></html>`;
  return `${head}<main><h1>Example</h1>`
    + `<p>${"Example text. ".repeat(50)}</p><a href="mailto:support@yulalab.com">support@yulalab.com</a>${form}</main></body></html>`;
}

const written = (text) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll("'", "&#x27;");
const HOST_PAGES = { "/privacy": "site", "/privacy/motion": "motion" };
/** What the pages with a version of that day list as changed, and how often which address of ours stands where a form would be. */
const DATED = { "/privacy": [], "/privacy/motion": ["change", "periods", "notice"], "/delete-account/motion": ["deletionPeriods"], "/privacy/lifeos": ["supportPeriods"] };
const MAILS = { "/contact": ["support", "support", "support", "yula"], "/consulting": ["yula"], "/delete-account/lifeos": ["support", "support"], "/delete-account/motion": ["support"] };
const movedPart = (locale, url, texts) => [
  HOST_PAGES[url] ? `<p>${written(texts[HOST_PAGES[url]][locale])}</p>` : "",
  DATED[url] ? `<h2>${MOVE_DAY}</h2>${DATED[url].map((name) => `<li>${written(texts[name][locale])}</li>`).join("")}` : "",
  ...(MAILS[url] ?? []).map((name) => `<a href="mailto:${name}@yulalab.com">${name}@yulalab.com</a>`),
].join("");
/** A made-up page of the first move. */
const movedPage = (locale, url, texts) => `<html lang="${locale}"><body><main>${movedPart(locale, url, texts)}</main></body></html>`;

/**
 * The files at the addresses without a language, made by the steps of the real one with its rules: a page the real build would refuse
 * stops the rehearsal too. Returns what the server has for each page.
 * @param {string} out the asset folder
 * @param {boolean} formsOpen LEADS_ENABLED=1 in the build
 * @param {(url: string, formsOpen: boolean) => string} [page]
 */
export function buildRoot(out, formsOpen, page = rootPage) {
  const app = mkdtempSync(path.join(realpathSync(tmpdir()), "yl045-app-"));
  try {
    const urls = [...new Set([...Object.keys(ROOT_STATIC_PAGES), ...rootAddresses()])];
    const built = urls.map((url) => ({ url, html: page(url, formsOpen) }));
    for (const { url, html } of built) {
      const file = path.join(app, `en${url}`);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(`${file}.html`, html);
      writeFileSync(`${file}.meta`, JSON.stringify({ headers: { "x-nextjs-prerender": "1" } }));
    }
    const pages = OTHER_LOCALES.flatMap((l) => urls.map((url) => ({ url: `/${l}${url}` })));
    writeReadyFiles(app, out, listRootPages(app, { formsOpen }).pages, pages, LOCALE_LABELS);
    copyStaticPages(app, out, listRootAddresses(app, { pages, isPlain: plainPrerender, formsOpen }));
    return built;
  } finally {
    rmSync(app, { recursive: true, force: true });
  }
}

const PRIVATE = await makePrivatePages(SUPPORTED_LOCALES);

/** The parts of a finished build that the check reads, in the places where the real one puts them. */
function writeBuild(root, write, head, first) {
  const next = path.dirname(SERVER);
  const html = "<html><head><title>x</title></head><body><main></main></body></html>";
  const form = "<html><body><form method=\"post\"></form></body></html>";
  const cache = ".open-next/cache/b1/route-cache";
  write(`${next}/BUILD_ID`, "b1");
  write(SERVER, JSON.stringify({ config: { env: { NEXT_PUBLIC_W8_EXPERIENCE: "1", NEXT_PUBLIC_JOURNEY_PAGES: "1", YULA_BUILD_SHA: head } } }));
  write(`${next}/routes-manifest.json`, JSON.stringify({ headers: [{ source: "/:path*", headers: [{ key: "X-A", value: "1" }] }] }));
  write(".open-next/worker.js", `${WRAPPED_WORKER}\n{ "X-A": "1" }\n${PRIVATE_CALL}\n`);
  writePrivatePages(path.join(root, ".open-next"), path.join(root, ".open-next/assets"), PRIVATE, SUPPORTED_LOCALES);
  write(".open-next/site-worker.js", "export default {};\n");
  writeSampleServer(root);
  write(".open-next/answer-rules.mjs", readFileSync(path.join(SOURCE, "scripts/cloudflare-answer-rules.mjs"), "utf8"));
  write(".open-next/cloudflare/next-env.mjs", "export const production = {};\nexport const development = {};\nexport const test = {};\n");
  write(".open-next/assets/_headers", `/*\n  X-A: 1\n${STATIC_ANSWERS.map((url) => `${url}\n  Content-Type: x\n`).join("")}`);
  write(".open-next/assets/index.html", html);
  write(".open-next/assets/tr.html", html);
  write(`${cache}/APP_PAGE/h0/$/en.cache`, JSON.stringify({ type: "app", html }));
  write(`${cache}/APP_PAGE/h0/$/tr.cache`, JSON.stringify({ type: "app", html }));
  // The setting the real build gets, from the same file (productionBuildEnv).
  const texts = JSON.parse(readFileSync(path.join(root, HOST_TEXT), "utf8"));
  const asEntry = (text) => JSON.stringify({ type: "app", html: text });
  const page = (url, formsOpen) => (first ? rootPage(url, formsOpen).replace("</main>", () => `${movedPart("en", url, texts)}</main>`) : rootPage(url, formsOpen));
  const english = buildRoot(path.join(root, ".open-next/assets"), readProfile(root, "production").vars?.LEADS_ENABLED === "1", page);
  for (const [i, page] of english.entries()) write(`${cache}/APP_PAGE/l${i}/$/en${page.url}.cache`, JSON.stringify({ type: "app", html: page.html }));
  for (const l of OTHER_LOCALES) write(`${cache}/APP_PAGE/t/$/${l}/terms.cache`, JSON.stringify({ type: "app", html: sampleTermsPage(l) }));
  // YL-091: the not-found page of each language, in the page cache and in front of the site.
  const unknown = SUPPORTED_LOCALES.map((locale, i) => {
    const file = `${cache}/APP_PAGE/u${i}/$/${locale}/${SOURCE_PAGE}`;
    write(`${file}.cache`, JSON.stringify({ type: "app", html }));
    write(`${file}.html`, html);
    return { locale, source: path.join(root, `${file}.html`) };
  });
  writeUnknownPages(path.join(root, ".open-next"), path.join(root, ".open-next/assets"), unknown, namesWithPage(english.map((page) => `/en${page.url}`)));
  const robots = "User-Agent: *\nAllow: /\nSitemap: https://yulalab.com/sitemap.xml\n";
  write(`${cache}/APP_ROUTE/h1/$/robots.txt.cache`, JSON.stringify({ type: "route", body: robots }));
  for (const url of STATIC_ANSWERS) write(`.open-next/assets${url}`, url === "/robots.txt" ? robots : "x");
  // The page Next shows when all else failed holds a form of its own, the button "Reload", in every real build.
  write(`${cache}/APP_PAGE/e/$/_global-error.cache`, asEntry(first ? form : html));
  const closed = first ? [...new Set([...Object.keys(DATED), ...FORM_PAGES.map((name) => `/${name}`)])] : [];
  for (const l of languages(root)) {
    for (const url of closed) {
      if (l !== "en") write(`.open-next/assets/${l}${url}.html`, movedPage(l, url, texts));
      else if (!english.some((made) => made.url === url)) {
        write(`${cache}/APP_PAGE/f/$/en${url}.cache`, asEntry(movedPage(l, url, texts)));
        write(`.open-next/assets${url}.html`, movedPage(l, url, texts));
      }
    }
    for (const [i, page] of (first ? [] : FORM_PAGES).entries()) {
      if (l !== "en") write(`.open-next/assets/${l}/${page}.html`, form);
      else if (!english.some(({ url }) => url === `/${page}`)) {
        write(`${cache}/APP_PAGE/p${i}/$/en/${page}.cache`, JSON.stringify({ type: "app", html: form }));
        write(`.open-next/assets/${page}.html`, form);
      }
    }
  }
  // Left over from an earlier build: must not answer for this one.
  write(".open-next/cache/b0/route-cache/APP_PAGE/p1/$/en/consulting.cache", JSON.stringify({ type: "app", html: form }));
  write(RECORD, buildRecord(root, head));
}

export const headOf = (root) => readFileSync(path.join(root, ".git/refs/heads/main"), "utf8").trim();

/** A sheet on which everything is as the day needs it. */
export function goodSheet(root, moment = "before", kind = "full") {
  const rows = rowsFor(namesRead(root));
  const state = (r) => {
    const asked = kind === "full" ? r.day : firstMoveDay(r);
    const day = typeof asked === "string" ? asked : asked[moment];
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
  "privacy notice names another host": inFile(FACTS, swap('host: "Cloudflare"', 'host: "Example"'), /does not name Cloudflare/),
  "privacy notice names the host by the way": inFile(FACTS, swap('host: "Cloudflare"', 'host: "Example, not Cloudflare"'), /does not name Cloudflare/),
  "privacy notice with an empty database provider": inFile(FACTS, swap('database: "Supabase"', 'database: " "'), /provider of the database/),
  "privacy notice without the database provider": inFile(FACTS, swap('database: "Supabase"', "database: null"), /provider of the database/),
  "a day of the move that is still to come": inFile(HOST_DAY, swap("= null", '= "2999-01-01"'), /^code: the day of the move/),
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
  "mail sent by Amazon, its secret key not entered": { ...onSheet("site", "MAIL_SES_SECRET_KEY", "missing", /forms on without mail/), file: SENDER, change: swap('MailProvider = "sendgrid";', 'MailProvider = "ses";') },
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
  "a page of the build damaged": { ...inFile(".open-next/cache/b1/route-cache/APP_PAGE/p1/$/en/consulting.cache", () => "made-up-value-7f3", /1 page\(s\) could not be read/), build: true },
  "English page without its form, an older build had one": { ...inFile(".open-next/cache/b1/route-cache/APP_PAGE/p1/$/en/consulting.cache", swap(/<form.*<\/form>/, ""), /en\/consulting was made without its form/), build: true },
  "file at the address without a language made without its form": { ...inFile(".open-next/assets/consulting.html", swap(/<form.*<\/form>/, ""), /page consulting was made without its form/), build: true },
  "Turkish page without its form": { ...inFile(".open-next/assets/tr/consulting.html", swap(/<form.*<\/form>/, ""), /tr\/consulting was made without its form/), build: true },
  "German page without its form": { ...inFile(".open-next/assets/de/contact.html", swap(/<form.*<\/form>/, ""), /de\/contact was made without its form/), build: true },
  "a commit the go did not name": { commit: "f".repeat(40), only: [/not the one named with --expect-sha/], build: true },
  "page made without its form": { ...inFile(CONTACT, swap(/<form.*<\/form>/, ""), /fr\/contact was made without its form/), build: true },
  "built page names the old host": { ...inFile(CONTACT, swap("<form", "Netlify, Inc.<form"), /name the old host, first fr\/contact/), build: true },
  "build of another commit": { ...inFile(SERVER, swap(/"YULA_BUILD_SHA":"./, '"YULA_BUILD_SHA":"x'), /not made from the checked-out commit/), build: true },
};

const NO_FORM = /^build: 1 page\(s\) hold a form/;
const NO_DAY = [/^code: the day of the move/, /name the old host, first src\//];
const NOTICE_ON = /^code: the privacy notice is on/;
const LOOK = '"NEXT_PUBLIC_JOURNEY_PAGES"';
const switchedOn = (name, value, ...only) => inFile(FILE, swap(LOOK, `"${name}": "${value}",\n    ${LOOK}`), new RegExp(`^file ${name}: on, must be off`), ...only);
const inBuild = (file, change, ...only) => ({ ...inFile(file, change, ...only), build: true });
const EN_CONSULTING = ".open-next/cache/b1/route-cache/APP_PAGE/f/$/en/consulting.cache";
/** The same for a candidate of the first move. */
export const FIRST_MOVE_FAULTS = {
  // The version of another day
  "the next privacy notice on": inFile(SWITCH, swap("= false", "= true"), NOTICE_ON),
  "privacy notice switch not readable": inFile(SWITCH, swap("= false", "= Boolean(1)"), NOTICE_ON),
  "privacy notice switch not in the checkout": inFile(SWITCH, null, NOTICE_ON),
  "no day of the move": inFile(HOST_DAY, swap(`"${MOVE_DAY}"`, "null"), ...NO_DAY),
  "a day of the move still to come": inFile(HOST_DAY, swap(MOVE_DAY, "2999-01-01"), ...NO_DAY),
  "a day of the move that does not exist": inFile(HOST_DAY, swap(MOVE_DAY, "2026-02-30"), ...NO_DAY),
  "a day of the move that is not the one meant": { moveDay: "2026-12-27", only: [/^code: the day of the move is 2026-12-26, not 2026-12-27/] },
  "a language without its sentence on the host": inFile(HOST_TEXT, swap(/("site": \{[\s\S]*?"de": ")[^"]*"/, '$1"'), /^code: the sentence on the host .* de$/),
  "a sentence that names another host": inFile(HOST_TEXT, swap(/("motion": \{[\s\S]*?"fr": "[^"]*?)Cloudflare, Inc\./, "$1Example, Inc."), /^code: the sentence on the host .* fr$/),
  "a page names the old host beside the changed sentence": inFile("src/app/[locale]/privacy/motion/page.tsx", swap("hostProviders(locale, ", "String("), /name the old host, first src\/app/),
  "the old host written into the recipients": inFile(FACTS, swap('HOST_MOVE_DAY === null ? "Netlify" : "Cloudflare"', '"Netlify"'), /name the old host, first src\/data\/privacy-facts/),
  // Settings
  "contact form on": switchedOn("LEADS_ENABLED", "1", /^contradiction: /),
  "studio on": switchedOn("STUDIO_ENABLED", "true", /^contradiction: /),
  "visit count on": switchedOn("NEXT_PUBLIC_ATTRIBUTION_ENABLED", "1", /^contradiction: /),
  "error reports on": switchedOn("ERROR_REPORTS_ENABLED", "1"),
  "the new look not on": inFile(FILE, swap(/.*"NEXT_PUBLIC_JOURNEY_PAGES".*\n/, ""), /^file NEXT_PUBLIC_JOURNEY_PAGES: NOT STATED, must be on/),
  "a way to the database in the file": inFile(FILE, swap('"vars": {', `"hyperdrive": [{ "binding": "YULA_INTAKE_HYPERDRIVE", "id": "${"1".repeat(32)}" }, { "binding": "YULA_MAIL_HYPERDRIVE", "id": "${"2".repeat(32)}" }],\n  "vars": {`), /names a way to a database/),
  "database access entered": onSheet("site", "YULA_INTAKE_DATABASE_URL", "there"),
  "mail key entered": onSheet("site", "SENDGRID_API_KEY", "there", /mail on without the sender name/),
  "health secret not entered": onSheet("site", "YULA_HEALTH_SECRET", "missing"),
  "mail timer open": onSheet("trigger", "LEADS_ENABLED", "on", /^contradiction: the mail timer/),
  "backup mail timer open": onSheet("github", "YULA_LEADS_ENABLED", "on", /^contradiction: the backup mail timer/),
  "deletion timer open": onSheet("purge", "YULA_PURGE_ENABLED", "on", /^contradiction: the deletion timer/),
  "forms of the old host on": onSheet("old", "LEADS_ENABLED", "on"),
  "secret not stated": onSheet("site", "MAIL_CRON_SECRET", undefined),
  // The finished build
  "no build": inBuild(".open-next/worker.js", null, /^build: missing/),
  "3D opening off in the build": inBuild(SERVER, swap('EXPERIENCE":"1"', 'EXPERIENCE":"0"'), /3D opening is off/),
  "build made with other settings": inBuild(RECORD, swap(`${LOOK}: "1"`, `${LOOK}: "1",\n  "LEADS_ENABLED": "1"`), /made with other settings/),
  "build made by hand": inBuild(RECORD, null, /no record of its settings/),
  "build of another commit": inBuild(SERVER, swap(/"YULA_BUILD_SHA":"./, '"YULA_BUILD_SHA":"x'), /not made from the checked-out commit/),
  "a commit the go did not name": { commit: "f".repeat(40), only: [/not the one named with --expect-sha/], build: true },
  "a built page holds a form": inBuild(CONTACT, swap("</main>", '<form method="post"></form></main>'), NO_FORM),
  "an English page in the page cache holds a form": inBuild(EN_CONSULTING, swap("</main>", "<form></form></main>"), NO_FORM),
  "a page that never had a form holds one": inBuild(".open-next/assets/tr.html", swap("</main>", "<form></form></main>"), NO_FORM),
  "no mail address where a form would be": inBuild(".open-next/assets/ja/delete-account/motion.html", swap(/mailto:/, "x:"), /^build: page ja\/delete-account\/motion shows no mail address of ours/),
  "the mail address only outside the page's own part": inBuild(CONTACT, swap(/(<a href="mailto:.*?<\/a>)(<\/main>)/, "$2$1"), /^build: page fr\/contact shows no mail address of ours/),
  "a page without the sentence on the host": inBuild(".open-next/assets/ko/privacy.html", swap(/<p>.*?<\/p>/, ""), /^build: page ko\/privacy does not say which company hosts/),
  "a page with the sentence of another language": inBuild(".open-next/assets/it/privacy.html", swap(/<p>.*?<\/p>/, "<p>Cloudflare, Inc. (USA) hosts yulalab.com; when you open a page, your IP address and browser details are processed on this company&#x27;s servers.</p>"), /^build: page it\/privacy does not say which company hosts/),
  "the sentence only in a script": inBuild(".open-next/assets/ko/privacy.html", swap(/<p>(.*?)<\/p>/, "<script>$1</script>"), /^build: page ko\/privacy does not say which company hosts/),
  "the sentence where nobody sees it": inBuild(".open-next/assets/ko/privacy.html", swap("<p>", '<p class="mt-4 hidden">'), /^build: page ko\/privacy holds words nobody sees/),
  "the sentence struck out": inBuild(".open-next/assets/ja/privacy/motion.html", swap(/<p>(.*?)<\/p>/, "<p><s>$1</s></p>"), /^build: page ja\/privacy\/motion holds words nobody sees/),
  "a page of another language at this address": inBuild(".open-next/assets/tr/contact.html", swap('lang="tr"', 'lang="en"'), /^build: page tr\/contact is not in the language of its address/),
  "one address of the contact page gone": inBuild(CONTACT, swap(/<a href="mailto:yula.*?<\/a>/, ""), /^build: page fr\/contact shows no mail address of ours/),
  "another of our addresses than the one of the page": inBuild(".open-next/assets/de/consulting.html", swap("mailto:yula@", "mailto:support@"), /^build: page de\/consulting shows no mail address of ours/),
  "an address that only begins like ours": inBuild(".open-next/assets/de/consulting.html", swap('yulalab.com"', 'yulalab.community"'), /^build: page de\/consulting shows no mail address of ours/),
  "a field without a form": inBuild(CONTACT, swap("</main>", '<input name="email"></main>'), NO_FORM),
  "a form of somebody else in a frame": inBuild(".open-next/assets/tr.html", swap("</main>", '<iframe src="https://example.test"></iframe></main>'), NO_FORM),
  "a form written in capitals": inBuild(CONTACT, swap("</main>", "<FORM></FORM></main>"), NO_FORM),
  "a button where a form would be": inBuild(CONTACT, swap("</main>", '<button type="button">x</button></main>'), /^build: page fr\/contact has a button where its form would be/),
  "a page with another day than the source": inBuild(".open-next/assets/es-419/privacy/motion.html", swap(MOVE_DAY, "2026-12-20"), /^build: page es-419\/privacy\/motion does not show the day of the move/),
  "a page that does not list its change": inBuild(".open-next/assets/ar/privacy/lifeos.html", swap(/<li>.*?<\/li>/, ""), /^build: page ar\/privacy\/lifeos does not list what changed/),
  "a page is missing": inBuild(".open-next/assets/pl/privacy/motion.html", null, /^build: page pl\/privacy\/motion not found/),
  "a page of the build damaged": inBuild(EN_CONSULTING, () => "made-up-value-7f3", /1 page\(s\) could not be read/),
  "built page names the old host": inBuild(CONTACT, swap("</main>", "Netlify, Inc.</main>"), /name the old host, first fr\/contact/),
};

/**
 * The reasons given for one fault. The candidate is put back afterwards.
 * @param {"full" | "first move"} [kind]
 */
export function withFault(root, fault, kind = "full") {
  const sheet = goodSheet(root, "before", kind);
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
    return checkCandidate(root, JSON.stringify(sheet, null, 1), { build: Boolean(fault.build), commit: fault.commit ?? headOf(root), kind, moveDay: fault.moveDay ?? MOVE_DAY }).red;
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
    for (const [sender, name] of [["google", "Google"], ["ses", "Amazon"]]) {
      const other = makeCandidate(sender);
      try {
        const { red } = checkCandidate(other, JSON.stringify(goodSheet(other)), { commit: headOf(other) });
        say(!red.length, `complete candidate, mail sent by ${name}: ${red.length ? "RED" : "GREEN"}`, red);
      } finally {
        rmSync(other, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      }
    }
    const faults = (at, list, kind) => {
      for (const [name, fault] of Object.entries(list)) {
        const red = withFault(at, fault, kind);
        const wrong = judgeFault(fault, red);
        say(!wrong.length, `${kind === "full" ? "" : `${kind}, `}${name}: ${red.length ? "RED" : "GREEN"}`, wrong.length ? wrong : red);
      }
    };
    faults(root, FAULTS, "full");
    const moved = makeCandidate("sendgrid", "first move");
    try {
      for (const moment of ["before", "after"]) {
        const { red } = checkCandidate(moved, JSON.stringify(goodSheet(moved, moment, "first move")), { commit: headOf(moved), kind: "first move", moveDay: MOVE_DAY });
        say(!red.length, `complete first move, ${moment} the move: ${red.length ? "RED" : "GREEN"}`, red);
      }
      // Neither kind passes as the other, with neither sheet.
      for (const [at, own, other] of [[moved, "first move", "full"], [root, "full", "first move"]]) {
        for (const sheet of [own, other]) {
          const { red } = checkCandidate(at, JSON.stringify(goodSheet(at, "before", sheet)), { commit: headOf(at), kind: other, moveDay: MOVE_DAY });
          say(red.length > 0, `a "${own}" version asked as "${other}", sheet of "${sheet}": ${red.length ? "RED" : "GREEN"}`);
        }
      }
      faults(moved, FIRST_MOVE_FAULTS, "first move");
    } finally {
      rmSync(moved, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  console.log(`\n${Object.keys(FAULTS).length + Object.keys(FIRST_MOVE_FAULTS).length + 9} runs, ${failed} not as expected`);
  return failed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) process.exit(main());
