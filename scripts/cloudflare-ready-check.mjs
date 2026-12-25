// YL-032 slice b: runs a finished `pnpm cf:build` in local `wrangler dev` (no login, no deploy) and checks
// the 11 Turkish pages with the site working and failing. Usage, after cf:build:
//   node scripts/cloudflare-ready-check.mjs        exit 0 = every check passed
// It works on copies under .wrangler/ready-check and uses the ready files the build itself wrote.
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SUPPORTED_LOCALES } from "../src/i18n/locales.ts";
import { copyBuild, get, serve } from "./cloudflare-local.mjs";
import { askPrivate, comparePrivate, withoutReadyPages } from "./cloudflare-private-check.mjs";
import { PRIVATE_FROM_FILE } from "./cloudflare-private-pages.mjs";
import { LATE_MS } from "./cloudflare-ready-files.mjs";
import { checkServerOff, DEAD_WORKER } from "./cloudflare-server-off.mjs";
import { heldBack, rootAddresses } from "./cloudflare-root-address.mjs";
import { READY_DIR, ROOT_STATIC_PAGES } from "./cloudflare-root-pages.mjs";
import { UNKNOWN_FROM_FILE } from "./cloudflare-unknown-address.mjs";
import { UNKNOWN_DIR } from "./cloudflare-unknown-answer.mjs";
import { askAll, compareUnknown, oldWay } from "./cloudflare-unknown-check.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const work = path.join(root, ".wrangler/ready-check");
const PAGES = Object.keys(ROOT_STATIC_PAGES);
const WORKER_ONLY = ["/data-request/verify", "/motion/consent", "/contact", "/"];
const VISITORS = {
  "no cookie": {},
  "cookie de": { cookie: "NEXT_LOCALE=de" },
  "English browser": { "accept-language": "en-US,en;q=0.9" },
  "Turkish browser": { "accept-language": "tr-TR,tr;q=0.9,en;q=0.8" },
};
const THROW = "export const handler = async () => { throw new Error('broken on purpose'); };\n";
const HANG = "export const handler = () => new Promise(() => {});\n";
// The same while the server part loads (YL-093: a file of its own, loaded inside the first request that needs it).
const THROW_LOADING = "throw new Error('broken on purpose');\nexport const handler = 0;\n";
const HANG_LOADING = "await new Promise(() => {});\nexport const handler = 0;\n";
// What is broken in each copy: file of `.open-next` -> its new text.
const CASES = {
  today: { entry: ".open-next/worker.js", broken: {} },
  working: { entry: "scripts/cloudflare-worker.mjs", broken: {} },
  "server throws": { entry: "scripts/cloudflare-worker.mjs", broken: { "middleware/handler.mjs": THROW } },
  "server answers 500": {
    entry: "scripts/cloudflare-worker.mjs",
    broken: { "middleware/handler.mjs": "export const handler = async () => new Response('x', { status: 500 });\n" },
  },
  "server never answers": {
    entry: "scripts/cloudflare-worker.mjs", few: true, broken: { "middleware/handler.mjs": HANG },
  },
  "pages never answer, the language step works": {
    entry: "scripts/cloudflare-worker.mjs", few: true, noCache: true, broken: { "server-functions/default/handler.mjs": HANG },
  },
  "pages fail, the language step works": {
    entry: "scripts/cloudflare-worker.mjs", noCache: true, broken: { "server-functions/default/handler.mjs": THROW },
  },
  "pages do not load, the language step works": {
    entry: "scripts/cloudflare-worker.mjs", noCache: true, broken: { "server-functions/default/late/server.mjs": THROW_LOADING },
  },
  "pages never finish loading, the language step works": {
    entry: "scripts/cloudflare-worker.mjs", few: true, noCache: true, broken: { "server-functions/default/late/server.mjs": HANG_LOADING },
  },
};

const problems = [];
let checks = 0;
const check = (ok, text) => { checks += 1; if (!ok) problems.push(text); };
for (const page of PAGES) check(existsSync(path.join(root, ".open-next/assets", READY_DIR, `${page}.html`)), `build: no ready file for ${page}`);

function prepare(name, { entry, broken, noCache }) {
  const dir = path.join(work, name.replace(/\W+/g, "-"));
  const out = copyBuild(dir, { entry, cache: !noCache });
  // YL-039: a page switched on as a file never reaches the Worker, and this check is about the Worker.
  for (const url of rootAddresses()) rmSync(path.join(out, `assets${url}.html`));
  rmSync(path.join(out, "assets/index.html"));
  for (const [file, text] of Object.entries(broken)) writeFileSync(path.join(out, file), text);
  return dir;
}

// Locally the asset layer makes the ETag of a file from its path and time, so two copies of one build differ in it and in
// nothing else. Only the value, only of its own answers: that there is one and its form are compared like everything else.
const compared = (r) => ("cf-cache-status" in r.headers && r.headers.etag ? { ...r.headers, etag: r.headers.etag.replace(/[0-9a-f]{32}/, "of this copy") } : r.headers);
const nonce = (r) => JSON.stringify([r.status, compared(r), r.body]).replace(/nonce(-|=\\+")[\w+/=-]+/g, "nonce");
/** Where two answers part, so that a red row names its cause. */
const difference = (a, b) => {
  const names = [...new Set([...Object.keys(a.headers), ...Object.keys(b.headers)])].filter((h) => String(a.headers[h]) !== String(b.headers[h]));
  const at = [...a.body].findIndex((c, i) => c !== b.body[i]);
  return `${names.map((h) => `${h}: ${a.headers[h]} -> ${b.headers[h]}`).join("; ") || "same headers"}; body ${a.body.length} -> ${b.body.length}${a.body === b.body ? "" : ` from ${JSON.stringify(a.body.slice(at, at + 60))} to ${JSON.stringify(b.body.slice(at, at + 60))}`}`;
};
const SECURITY = ["content-security-policy", "strict-transport-security", "x-frame-options", "x-content-type-options", "referrer-policy", "permissions-policy"];
const isReady = (r) => r.status === 200 && SECURITY.every((h) => r.headers[h] && r.headers[h] === today["no cookie /privacy"].headers[h]) && r.headers["x-yula-ready-file"] === "1" && r.headers["cache-control"] === "no-store"
  && !r.headers["set-cookie"] && !r.headers.etag && /text\/html/.test(r.headers["content-type"]) && /<html[^>]* lang="en"/.test(r.body)
  && r.body.includes("data-ready-languages") && /noindex/.test(r.headers["x-robots-tag"] ?? "");

rmSync(work, { recursive: true, force: true });
const today = {};
for (const [name, options] of Object.entries(CASES)) {
  const dir = prepare(name, options);
  const table = {};
  const log = await serve(dir, async () => {
    for (const [visitor, headers] of Object.entries(VISITORS)) {
      // `few`: every answer takes ten seconds and the other pages never answer, so one page per visitor.
      for (const page of options.few ? ["/privacy"] : [...PAGES, ...WORKER_ONLY]) {
        const r = await get(page, headers);
        const key = `${visitor} ${page}`;
        const said = r.headers["x-yula-ready-file"] ? "ready file" : `${r.status} ${r.headers.location ?? ""}`.trim();
        const row = (table[visitor] ??= {});
        const kind = said.replace(page, "<page>");
        if (PAGES.includes(page)) row[kind] = (row[kind] ?? 0) + 1;
        if (name === "today") {
          today[key] = r;
          // The address alone names the language: the same page for every browser and every saved choice.
          if (PAGES.includes(page)) check(r.status === 200 && /<html[^>]* lang="en"/.test(r.body) && !r.headers["set-cookie"], `today: ${key} answers ${said}`);
        }
        else if (name === "working") check(nonce(r) === nonce(today[key]), `${name}: ${key} differs from today (${said})`);
        else if (WORKER_ONLY.includes(page)) check(!r.headers["x-yula-ready-file"] && !r.body.includes("data-ready-languages"), `${name}: ${key} came from a file`);
        else check(isReady(r), `${name}: ${key} is not the ready file (${said})`);
      }
    }
    if (options.noCache) {
      const r = await get("/DE/privacy", VISITORS["Turkish browser"]);
      check(r.status === 307 && r.headers.location === "/de/privacy", `${name}: the language step answers ${r.status} ${r.headers.location ?? ""}`);
    }
    if (options.few) {
      const wait = new Promise((r) => { setTimeout(r, LATE_MS + 2000); });
      const r = await Promise.race([get(WORKER_ONLY[0]).catch(() => undefined), wait]);
      check(!r?.headers["x-yula-ready-file"], `${name}: ${WORKER_ONLY[0]} came from a file`);
    }
    if (name === "today" || name === "working") {
      for (const [url, headers, method = "GET"] of [["/privacy/", {}], ["/privacy?x=1", VISITORS["English browser"]], ["/privacy", {}, "HEAD"],
        ["/tr/privacy", {}], ["/EN/privacy", {}], ["/privacy", { rsc: "1" }], ["/terms", { rsc: "1", "next-router-prefetch": "1" }], ["/privacy/none", {}], ["/privacy", {}, "POST"]]) {
        const key = `${method} ${url} ${JSON.stringify(headers)}`;
        const r = await get(url, headers, method);
        if (name === "today") today[key] = r;
        else check(nonce(r) === nonce(today[key]), `${name}: ${key} differs from today (${r.status}): ${difference(today[key], r)}`);
      }
    }
    if (name === "server throws") {
      for (const page of PAGES) {
        const links = [...(await get(page)).body.matchAll(/<a href="([^"]*)" hreflang="([^"]*)"/g)];
        check(links.length === SUPPORTED_LOCALES.length - 1, `${name}: ${page} has ${links.length} language links`);
        for (const [, url, locale] of links) {
          const r = await get(url);
          check(r.status === 200 && r.body.includes(`<html lang="${locale}"`), `${name}: language link ${url} answers ${r.status}`);
        }
      }
      const head = await get("/terms", {}, "HEAD");
      check(head.status === 200 && head.headers["x-yula-ready-file"] === "1", `${name}: HEAD answers ${head.status}`);
      const old = await get("/privacy/ostinato");
      check(old.status === 308 && old.headers.location === "/privacy/motion", `${name}: old address answers ${old.status}`);
      check(isReady(await get("/privacy/?x=1", { "if-none-match": "*", range: "bytes=0-1" })), `${name}: slash, query and conditions`);
      console.log(`  a visitor asking for /${READY_DIR}/privacy gets ${(await get(`/${READY_DIR}/privacy`)).status} here; on Cloudflare /cdn-cgi/ is reserved`);
    }
  });
  // YL-039, step back of 2026-12-24: the start took 871 ms (p99) of the 1 s Cloudflare allows, so nothing is loaded early.
  check(!log.includes("server part did not load at the start"), `${name}: the server part is loaded at the start`);
  if (!/^(today|working)$/.test(name)) check((options.few ? /ready file for \/privacy: no answer in time/ : /ready file for \/privacy: /).test(log), `${name}: the failure is not in the log`);
  console.log(`${name}\n${Object.entries(table).map(([v, t]) => `  ${v}: ${JSON.stringify(t)}`).join("\n")}`);
}

// YL-039: the pages that are files, with a Worker that answers nobody.
{
  const dir = path.join(work, "server-off");
  const out = copyBuild(dir, { entry: ".open-next/worker.js" });
  writeFileSync(path.join(out, "worker.js"), DEAD_WORKER);
  const own = ["/", ...rootAddresses()];
  const stillWorker = ["/studio", "/press", "/yok-boyle", ...heldBack()];
  await serve(dir, async () => {
    const { pages, old } = await checkServerOff(get, check, { own, stillWorker, redirects: readFileSync(path.join(out, "assets/_redirects"), "utf8"), visitors: VISITORS });
    console.log(`server off: ${pages} pages answer from their file; old addresses: ${old.join(" ")}`);
  });
}

// YL-091: every kind of address with the ready not-found pages and, in a second copy, without them.
if (UNKNOWN_FROM_FILE.preview) {
  const manifest = JSON.parse(readFileSync(path.join(root, ".next/prerender-manifest.json"), "utf8"));
  const pages = Object.keys(manifest.routes).filter((url) => !url.startsWith("/_")).map((url) => url.replace(/^\/en(?=\/|$)/, "") || "/");
  const answers = [];
  for (const name of ["old-way", "ready"]) {
    const dir = path.join(work, `unknown-${name}`);
    const out = copyBuild(dir);
    if (name === "old-way") oldWay(path.join(out, "server-functions/default"));
    await serve(dir, async () => { answers.push(await askAll(get, pages)); });
  }
  const file = (locale) => readFileSync(path.join(root, ".open-next/assets", UNKNOWN_DIR, `${locale}.html`), "utf8");
  console.log(`unknown addresses: ${answers[0].size} answers compared, ${compareUnknown(...answers, file, check)} of them from a file`);
}

// YL-092: the two private pages from their files and, in a second copy, from Next.
if (PRIVATE_FROM_FILE.preview) {
  const answers = [];
  for (const name of ["old-way", "ready"]) {
    const dir = path.join(work, `private-${name}`);
    const worker = path.join(copyBuild(dir), "worker.js");
    if (name === "old-way") writeFileSync(worker, withoutReadyPages(readFileSync(worker, "utf8")));
    const log = await serve(dir, async () => { answers.push(await askPrivate(get)); });
    check(!log.includes("c0ffee42"), `private pages, ${name}: the token is in the log`);
  }
  console.log(`private pages: ${answers[0].size} answers compared, ${comparePrivate(...answers, check)} of them from a file`);
}
if (!process.argv.includes("--keep")) rmSync(work, { recursive: true, force: true });
for (const p of problems) console.error(`  x ${p}`);
console.log(`cloudflare-ready-check: ${checks} checks, ${problems.length} failed`);
process.exit(problems.length ? 1 : 0);
