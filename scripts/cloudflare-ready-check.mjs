// YL-032 slice b: runs a finished `pnpm cf:build` in local `wrangler dev` (no login, no deploy) and checks
// the 11 Turkish pages with the site working and failing. Usage, after cf:build:
//   node scripts/cloudflare-ready-check.mjs        exit 0 = every check passed
// It works on copies under .wrangler/ready-check, so the build itself never gets the ready files.
import { spawn, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LOCALE_LABELS, SUPPORTED_LOCALES } from "../src/i18n/locales.ts";
import { generate, listStaticPages, listTurkishPages, writeReadyFiles } from "./cloudflare-static-config.mjs";
import { LATE_MS } from "./cloudflare-ready-files.mjs";
import { READY_DIR, TURKISH_STATIC_PAGES } from "./cloudflare-turkish-pages.mjs";
import { readProfile } from "./cloudflare-profile.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const work = path.join(root, ".wrangler/ready-check");
const PORT = 3352;
const PAGES = Object.keys(TURKISH_STATIC_PAGES);
const WORKER_ONLY = ["/data-request/verify", "/motion/consent", "/contact", "/"];
const VISITORS = {
  "no cookie": {},
  "cookie de": { cookie: "NEXT_LOCALE=de" },
  "English browser": { "accept-language": "en-US,en;q=0.9" },
  "Turkish browser": { "accept-language": "tr-TR,tr;q=0.9,en;q=0.8" },
};
const THROW = "export const handler = async () => { throw new Error('broken on purpose'); };\n";
const HANG = "export const handler = () => new Promise(() => {});\n";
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
  "pages never answer, language choice works": {
    entry: "scripts/cloudflare-worker.mjs", few: true, noCache: true, broken: { "server-functions/default/handler.mjs": HANG },
  },
  "pages fail, language choice works": {
    entry: "scripts/cloudflare-worker.mjs", noCache: true, broken: { "server-functions/default/handler.mjs": THROW },
  },
};

const problems = [];
let checks = 0;
const check = (ok, text) => { checks += 1; if (!ok) problems.push(text); };

// node:http, because fetch() adds an Accept-Language header of its own.
const get = (url, headers = {}, method = "GET") => new Promise((resolve, reject) => {
  http.request({ method, host: "127.0.0.1", port: PORT, path: url, headers: { ...headers, host: "localhost" }, agent: false }, (res) => {
    const chunks = [];
    res.on("data", (c) => chunks.push(c)).on("error", reject).on("end", () => {
      const own = Object.entries(res.headers).filter(([k]) => !/^(date|connection|keep-alive|transfer-encoding|content-length)$/.test(k));
      resolve({ status: res.statusCode, headers: Object.fromEntries(own), body: Buffer.concat(chunks).toString("utf8") });
    });
  }).on("error", reject).end();
});

function prepare(name, { entry, broken, noCache }) {
  const dir = path.join(work, name.replace(/\W+/g, "-"));
  const out = path.join(dir, ".open-next");
  mkdirSync(dir, { recursive: true });
  const cp = spawnSync("cp", [process.platform === "darwin" ? "-Rc" : "-R", path.join(root, ".open-next"), out], { encoding: "utf8" });
  if (cp.status !== 0) throw new Error(`copy failed: ${cp.stderr}`);
  if (!noCache) cpSync(path.join(out, "cache"), path.join(out, "assets/cdn-cgi/_next_cache"), { recursive: true });
  for (const f of ["cloudflare-worker.mjs", "cloudflare-ready-files.mjs", "cloudflare-turkish-pages.mjs"]) {
    cpSync(path.join(root, "scripts", f), path.join(dir, "scripts", f));
  }
  for (const [file, text] of Object.entries(broken)) writeFileSync(path.join(out, file), text);
  // The committed profile without its guard (which refuses exactly this) and with the entry under test.
  writeFileSync(path.join(dir, "wrangler.json"), JSON.stringify({ ...readProfile(root, "preview"), $schema: undefined, build: undefined, main: entry }));
  return dir;
}

async function serve(dir, run) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLOUDFLARE|CF|WRANGLER)_/.test(k)));
  const child = spawn(path.join(root, "node_modules/.bin/wrangler"), ["dev", "--local", "--port", String(PORT), "--config", "wrangler.json"], {
    cwd: dir, detached: true, env: { ...env, WRANGLER_SEND_METRICS: "false", CLOUDFLARE_CF_FETCH_ENABLED: "false", CI: "1" },
  });
  const stop = () => { process.kill(-child.pid, "SIGTERM"); process.exit(130); };
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, stop);
  let log = "";
  for (const s of [child.stdout, child.stderr]) s.on("data", (d) => { log += d; });
  try {
    for (let i = 0; !/Ready on/.test(log); i += 1) {
      if (i > 240 || child.exitCode !== null) throw new Error(`wrangler dev did not start:\n${log.slice(-2000)}`);
      await new Promise((r) => setTimeout(r, 500));
    }
    await run();
    return log;
  } finally {
    for (const signal of ["SIGINT", "SIGTERM"]) process.removeListener(signal, stop);
    const closed = new Promise((r) => child.once("exit", r));
    if (child.exitCode === null) { process.kill(-child.pid, "SIGTERM"); await closed; }
  }
}

const { redirectsFile } = await generate();
const appDir = path.join(root, ".next/server/app");
const pages = listStaticPages(appDir, { locales: [...SUPPORTED_LOCALES], redirectsFile });
const turkish = listTurkishPages(appDir, { redirectsFile, preview: true }).pages;
const nonce = (r) => JSON.stringify([r.status, r.headers, r.body]).replace(/nonce(-|=\\+")[\w+/=-]+/g, "nonce");
const SECURITY = ["content-security-policy", "strict-transport-security", "x-frame-options", "x-content-type-options", "referrer-policy", "permissions-policy"];
const isReady = (r) => r.status === 200 && SECURITY.every((h) => r.headers[h] && r.headers[h] === today["no cookie /privacy"].headers[h]) && r.headers["x-yula-ready-file"] === "1" && r.headers["cache-control"] === "no-store"
  && !r.headers["set-cookie"] && !r.headers.etag && /text\/html/.test(r.headers["content-type"]) && /<html[^>]* lang="tr"/.test(r.body)
  && r.body.includes("data-ready-languages") && /noindex/.test(r.headers["x-robots-tag"] ?? "");

rmSync(work, { recursive: true, force: true });
const today = {};
for (const [name, options] of Object.entries(CASES)) {
  const dir = prepare(name, options);
  writeReadyFiles(appDir, path.join(dir, ".open-next/assets"), turkish, pages, LOCALE_LABELS);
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
          const to = { "cookie de": "/de", "English browser": "/en" }[visitor];
          const right = to ? r.status === 307 && r.headers.location === `${to}${page}` : r.status === 200 && /<html[^>]* lang="tr"/.test(r.body);
          if (PAGES.includes(page)) check(right, `today: ${key} answers ${said}`);
        }
        else if (name === "working") check(nonce(r) === nonce(today[key]), `${name}: ${key} differs from today (${said})`);
        else if (WORKER_ONLY.includes(page)) check(!r.headers["x-yula-ready-file"] && !r.body.includes("data-ready-languages"), `${name}: ${key} came from a file`);
        else if (options.noCache && today[key].status !== 200) check(r.status === today[key].status && r.headers.location === today[key].headers.location, `${name}: ${key} lost its language (${said})`);
        else check(isReady(r), `${name}: ${key} is not the ready file (${said})`);
      }
    }
    if (options.few) {
      const wait = new Promise((r) => { setTimeout(r, LATE_MS + 2000); });
      const r = await Promise.race([get(WORKER_ONLY[0]).catch(() => undefined), wait]);
      check(!r?.headers["x-yula-ready-file"], `${name}: ${WORKER_ONLY[0]} came from a file`);
    }
    if (name === "today" || name === "working") {
      for (const [url, headers, method = "GET"] of [["/privacy/", {}], ["/privacy?x=1", VISITORS["English browser"]], ["/privacy", {}, "HEAD"],
        ["/tr/privacy", {}], ["/privacy", { rsc: "1" }], ["/terms", { rsc: "1", "next-router-prefetch": "1" }], ["/privacy/none", {}], ["/privacy", {}, "POST"]]) {
        const key = `${method} ${url} ${JSON.stringify(headers)}`;
        const r = await get(url, headers, method);
        if (name === "today") today[key] = r;
        else check(nonce(r) === nonce(today[key]), `${name}: ${key} differs from today (${r.status})`);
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
  if (!/^(today|working)$/.test(name)) check((options.few ? /ready file for \/privacy: no answer in time/ : /ready file for \/privacy: /).test(log), `${name}: the failure is not in the log`);
  console.log(`${name}\n${Object.entries(table).map(([v, t]) => `  ${v}: ${JSON.stringify(t)}`).join("\n")}`);
}
if (!process.argv.includes("--keep")) rmSync(work, { recursive: true, force: true });
for (const p of problems) console.error(`  x ${p}`);
console.log(`cloudflare-ready-check: ${checks} checks, ${problems.length} failed`);
process.exit(problems.length ? 1 : 0);
