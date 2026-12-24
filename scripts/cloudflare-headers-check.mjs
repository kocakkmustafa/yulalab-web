// YL-033: runs a finished `pnpm cf:build` in local `wrangler dev` (no login, no deploy) and checks headers,
// cookies and cache of every kind of answer, from the asset layer and from the Worker, the two private
// verification pages with a made-up token, and what the uploaded folder holds. After cf:build:
//   node scripts/cloudflare-headers-check.mjs        exit 0 = every check passed
// The table it proves: docs/cloudflare-preview.md, "Response classes".
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SUPPORTED_LOCALES } from "../src/i18n/locales.ts";
import { copyBuild, get, serve } from "./cloudflare-local.mjs";
import { PRIVATE_DIR, PRIVATE_PAGES } from "./cloudflare-private-answer.mjs";
import { PRIVATE_FROM_FILE } from "./cloudflare-private-pages.mjs";
import { STATIC_ANSWERS } from "./cloudflare-static-answers.mjs";
import { turkishAddresses } from "./cloudflare-turkish-address.mjs";
import { READY_DIR, TURKISH_STATIC_PAGES } from "./cloudflare-turkish-pages.mjs";
import { UNKNOWN_FROM_FILE } from "./cloudflare-unknown-address.mjs";
import { UNKNOWN_DIR } from "./cloudflare-unknown-answer.mjs";
import { generate, listStaticPages, siteWideHeaders } from "./cloudflare-static-config.mjs";

process.env.NODE_ENV = "production"; // next.config.mjs relaxes the CSP in development
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const work = path.join(root, ".wrangler/headers-check");
const { headers: config, redirectsFile } = await generate();
const SITE = Object.entries(siteWideHeaders(config, { preview: true }));
const TOKEN = "c0ffee42".repeat(8); // made up
const DATA = `/_next/data/${readFileSync(path.join(root, ".next/BUILD_ID"), "utf8").trim()}`;
const JSON_POST = [{ "content-type": "application/json", origin: "https://yulalab.com" }, "POST"];
const VISITORS = [{}, { cookie: "NEXT_LOCALE=de" }, { "accept-language": "en-US,en;q=0.9" }, { "accept-language": "tr" }];

// class -> addresses. An entry is a path, or [path, headers, method, body].
const CLASSES = {
  "file (assets)": ["/icon.svg", "/portfolio-registry.json", "/manifest.webmanifest", "/brand/yulalab-banner.png", "/brand/fonts/hanken-grotesk-latin-1f21c6eaa000.woff2", "/.well-known/security.txt", ...STATIC_ANSWERS],
  "page (assets)": ["/en", "/de/privacy", "/zh-Hans/projects/lifeos", ["/en/privacy", { rsc: "1" }]],
  "redirect (assets)": ["/projects/burunfarki", "/case-studies/x", "/en/", "/delete-account/braavolabs"],
  "wrong method (assets)": [["/en", {}, "POST", "x"]],
  "file, wrong method (assets)": STATIC_ANSWERS.map((url) => [url, {}, "POST", "x"]),
  "page (Worker)": ["/", "/privacy", "/contact", "/lab", ["/privacy", { rsc: "1" }], ["/", {}, "HEAD"], ["/", {}, "POST", "x"]],
  "redirect (Worker)": ["/tr", "/tr/privacy", "/EN/privacy", "/links", "/en/links", "/privacy/", "/studio", "/en/studio", "/en/projects/burunfarki/", ...STATIC_ANSWERS.map((url) => `${url}/`), "//evil.example/x"],
  "image (Worker)": ["/_next/image?url=%2Fbrand%2Fyulalab-banner.png&w=640&q=75", ["/_next/image?url=%2Fprojects%2Flifeos%2Ficon.png&w=640&q=75", { accept: "image/webp" }]],
  API: ["/api/health", "/api/health/deep", "/api/health/jobs", "/api/challenge?purpose=lead", "/api/leads", "/api/events", "/api/data-request", "/api/data-request/complete", "/api/mail", "/api/mail/events", "/api/mail/timers", "/api/purge",
    ["/api/leads", ...JSON_POST, "{}"], ["/api/events", ...JSON_POST, "{}"], ["/api/data-request", ...JSON_POST, JSON.stringify({ token: TOKEN })], ["/api/leads", {}, "OPTIONS"]],
  "404 and 400 (Worker)": ["/yok-boyle", "/en/yok-boyle", "/yok/boyle?x=1", ["/yok-boyle", {}, "HEAD"], "/page-not-found", "/en/page-not-found", "/projects/yok-boyle", "/sv/privacy", "/x.txt", "/api/none", "/_next/static/none.js", "/%ff", "/_next/data/x/index.json", "/_next/image?url=%2Ficon.svg&w=64&q=75"],
  // Build output and settings that must never have an address.
  "not reachable": ["/_headers", "/_redirects", "/.env", "/worker.js", "/site-worker.js", "/answer-rules.mjs", "/private-answer.mjs", "/private-pages.mjs", "/wrangler.json", "/.next/BUILD_ID", "/server-functions/default/handler.mjs", "/late/server.mjs", "/server-functions/default/next-handler.mjs", "/_next/static/chunks/main.js.map", "/.open-next/worker.js"],
  "private page": ["/data-request/verify", "/motion/consent"].flatMap((p) => [p, `/en${p}`, `/tr${p}`, `/EN${p}`, `${p}/`, `/${p.slice(1).replace("/", "%2F")}`, `${p}?token=${TOKEN}`, `${p}/?token=${TOKEN}`,
    `${p.replace(/.(?=[^/]+$)/, "//")}?token=${TOKEN}`, `${DATA}${p}.json`, `${DATA}/en${p}.json?token=${TOKEN}`,
    `/tr${p}?token=${TOKEN}`, [p, {}, "HEAD"], [p, {}, "POST", `token=${TOKEN}`], [p, { rsc: "1" }]]),
};

// YL-039: with a group of Turkish pages switched on, their addresses belong to the asset layer for every visitor.
const own = turkishAddresses();
for (const [from, to] of [["page (Worker)", "page (assets)"], ["redirect (Worker)", "redirect (assets)"]]) {
  const moved = CLASSES[from].filter((e) => own.includes([e].flat()[0].replace(/(.)\/$/, "$1")));
  CLASSES[from] = CLASSES[from].filter((e) => !moved.includes(e));
  CLASSES[to].push(...moved);
}
CLASSES["page (assets)"].push(...own.filter((url) => !CLASSES["page (assets)"].includes(url)));

// The status each class must have, so that an error page with the right headers does not pass.
function wanted(kind, url, method, visitor, rsc) {
  const turkish = !visitor.cookie && !/^en/.test(visitor["accept-language"] ?? "");
  if (kind.startsWith("redirect")) return /^30[78]$/;
  if (kind.includes("wrong method")) return /^405$/;
  if (kind.startsWith("404")) return turkish ? /^40[04]$/ : /^(40[04]|307)$/;
  if (kind === "API") return url === "/api/none" ? /^404$/ : url === "/api/events" ? /^(204|40[0345])$/ : /* 404: the count is switched off (YL-079) */ /^(20\d|40[0135]|503)$/;
  if (method === "POST") return /^(200|307|405)$/;
  if (kind === "page (Worker)") return turkish ? /^200$/ : /^307$/;
  if (kind === "private page" && rsc) return /^(200|307)$/; // Next first adds `?_rsc` to the address
  if (kind === "private page") return /^\/en\/[^?]*$/.test(url) || (turkish && /^\/[a-z-]+\/[a-z]+(\?|$)/.test(url)) ? /^200$/ : /^(200|30[78])$/;
  return kind === "not reachable" ? /^(404|307)$/ : /^200$/;
}

const problems = [];
let checks = 0;
const check = (ok, text) => { checks += 1; if (!ok) problems.push(text); };
// RFC 9111: may a shared cache keep it? Said so, or by default for these statuses when nothing is said.
const shareable = (r, method) => /^(GET|HEAD)$/.test(method) && !/no-store|private/.test(r.headers["cache-control"] ?? "")
  && (/public|s-maxage/.test(r.headers["cache-control"] ?? "") || [200, 203, 204, 300, 301, 308, 404, 405, 410, 414, 501].includes(r.status));
const table = [];
/** A random key, or (YL-092, ready file) the fingerprints of exactly the scripts of this page. */
function ownKey(csp, body, method) {
  const allowed = /script-src ([^;]*)/.exec(csp)?.[1] ?? "";
  if (/^'nonce-[\w+/=-]+'$/.test(allowed)) return true;
  if (method === "HEAD") return /^'sha256-[\w+/]{43}=' 'sha256-[\w+/]{43}='$/.test(allowed);
  return allowed === [...body.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(([, code]) => `'sha256-${createHash("sha256").update(code).digest("base64")}'`).join(" ") && allowed !== "";
}

function judge(kind, key, method, r, status) {
  const h = r.headers;
  check(status.test(r.status), `${kind}: ${key}: answers ${r.status}`);
  // Only the asset layer names its cache; `_headers` would hide a page that moved to the other path.
  if (r.status === 200) check(("cf-cache-status" in h) === kind.endsWith("(assets)"), `${kind}: ${key}: answered by the other path`);
  const isPrivate = kind === "private page";
  for (const [name, value] of SITE) {
    const got = h[name.toLowerCase()];
    // Embeddable files (and answers at their addresses) carry no CORP: the rule of next.config.mjs.
    if (name === "Cross-Origin-Resource-Policy" && !isPrivate && (kind.startsWith("file") || /^\S+ \/_next\//.test(key))) {
      check(got === undefined, `${kind}: ${key}: ${name} is ${got}`);
      continue;
    }
    if (name === "Content-Security-Policy" && kind.startsWith("image")) {
      check(/sandbox/.test(got), `${kind}: ${key}: ${name} is ${got}`);
      continue;
    }
    const own = isPrivate && /^(Content-Security-Policy|Referrer-Policy|X-Robots-Tag)$/.test(name);
    check(own ? Boolean(got) : got === value, `${kind}: ${key}: ${name} is ${got}`);
  }
  const cache = h["cache-control"] ?? "";
  for (const cookie of h["set-cookie"] ?? []) {
    check(/no-store|private/.test(cache), `${kind}: ${key}: sets a cookie with Cache-Control "${cache}"`);
    check(/^NEXT_LOCALE=[\w-]+; Path=\/; Secure; SameSite=lax$/.test(cookie), `${kind}: ${key}: cookie ${cookie}`);
  }
  check(!/s-maxage=31536000/.test(cache), `${kind}: ${key}: one year in shared caches`);
  if (kind === "API" || isPrivate) check(/no-store/.test(cache), `${kind}: ${key}: Cache-Control "${cache}"`);
  if (kind === "not reachable") check(r.status === 404 || (r.status === 307 && /^\/(de|en)\/_(headers|redirects)$/.test(h.location)), `${key} answers ${r.status} ${h.location ?? ""}`);
  if (isPrivate) {
    check(h["referrer-policy"] === "no-referrer", `${key}: referrer ${h["referrer-policy"]}`);
    check(/noindex/.test(h["x-robots-tag"]), `${key}: robots ${h["x-robots-tag"]}`);
    check(/^default-src 'none'/.test(h["content-security-policy"]), `${key}: CSP ${h["content-security-policy"]}`);
    // At its normal address the page must keep its own policy, or its script (the confirm button) is blocked.
    if (r.status === 200 && !key.includes("/_next/data/")) check(ownKey(h["content-security-policy"], r.body, method), `${key}: the CSP does not name the page's own script`);
    if (r.status === 200 && method === "GET") check(/<meta name="robots" content="noindex,nofollow,noarchive">/.test(r.body), `${key}: no robots tag`);
  }
  // A redirect repeats the visitor's own address to that visitor; nothing else may repeat the token.
  const { location, ...rest } = h;
  check(!`${r.body}${JSON.stringify(rest)}`.includes(TOKEN), `${key}: the token is in the answer`);
  check(!location?.includes(TOKEN) || (isPrivate && location.startsWith("/")), `${key}: the token goes to ${location}`);
}

rmSync(work, { recursive: true, force: true });
const out = copyBuild(work);
const log = await serve(work, async () => {
  for (const [kind, entries] of Object.entries(CLASSES)) {
    const seen = new Set();
    for (const entry of entries) {
      const [url, headers = {}, method = "GET", body] = [entry].flat();
      const answers = [];
      for (const visitor of VISITORS) {
        const r = await get(url, { ...visitor, ...headers }, method, body);
        judge(kind, `${method} ${url}${headers.rsc ? " (rsc)" : ""} ${JSON.stringify(visitor)}`, method, r, wanted(kind, url, method, visitor, headers.rsc));
        answers.push(r);
        // YL-098: the small file of the build, not the original of 0.6 MB.
        if (headers.accept === "image/webp") check(r.headers["content-type"] === "image/webp" && r.body.length < 100_000, `${kind}: ${url}: ${r.headers["content-type"]}, not the small picture`);
        seen.add(`${r.status} · ${r.headers["cache-control"] ?? "-"} · Vary ${r.headers.vary?.split(",")[0] ?? "-"} · cookie ${r.headers["set-cookie"] ? "yes" : "no"}`);
      }
      // What a shared cache may keep must be the same for every visitor.
      if (answers.some((r) => shareable(r, method))) {
        const same = new Set(answers.map((r) => JSON.stringify([r.status, r.headers.location, r.body])));
        check(same.size === 1, `${kind}: ${method} ${url}: a shared cache could give one visitor's answer to another`);
      }
    }
    table.push(`${kind}\n${[...seen].sort().map((s) => `    ${s}`).join("\n")}`);
  }
});
check(!log.includes(TOKEN), "the token is in the log");

// The uploaded folder: every file has a known reason, and none belongs to a private address.
const pages = new Set(listStaticPages(path.join(root, ".next/server/app"), { locales: [...SUPPORTED_LOCALES], redirectsFile }).map((p) => p.file));
const tracked = new Set(execFileSync("git", ["ls-files", "-z", "public"], { cwd: root, encoding: "utf8" }).split("\0").map((f) => f.slice("public/".length)));
// The ready files of YL-032: these names and no other in that folder.
const ready = new Set(Object.keys(TURKISH_STATIC_PAGES).map((url) => `${READY_DIR}${url}.html`));
if (UNKNOWN_FROM_FILE.preview) for (const l of SUPPORTED_LOCALES) ready.add(`${UNKNOWN_DIR}/${l}.html`); // YL-091
if (PRIVATE_FROM_FILE.preview) for (const f of Object.values(PRIVATE_PAGES)) for (const l of SUPPORTED_LOCALES) ready.add(`${PRIVATE_DIR}/${f}/${l}.html`); // YL-092
const assets = path.join(out, "assets");
const files = readdirSync(assets, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.relative(assets, path.join(e.parentPath, e.name)));
for (const f of files) {
  check(tracked.has(f) || STATIC_ANSWERS.includes(`/${f}`) || pages.has(f) || ready.has(f) || own.includes(`/${f.replace(/\.html$/, "")}`) || /^(_next\/static|_img|og|opengraph-image|cdn-cgi\/_next_cache)\/|^(BUILD_ID|_headers|_redirects)$/.test(f), `unexpected file in the upload: ${f}`);
  check(!/\.map$|(^|\/)\.(env|dev)|data-request\/verify|motion\/consent|\/api\//.test(f), `private file in the upload: ${f}`);
  if (/\.(html|js|css|json|cache|txt|svg|webmanifest)$|^[^.]+$/.test(f)) {
    const text = readFileSync(path.join(assets, f), "utf8");
    check(!/postgres(?:ql)?:\/\/|-----BEGIN|\/Users\/|\/home\/|sourceMappingURL=(?!data:)/.test(text) && !text.includes(TOKEN), `private text in the upload: ${f}`);
  }
}
if (!process.argv.includes("--keep")) rmSync(work, { recursive: true, force: true });
console.log(`${table.join("\n")}\nuploaded files: ${files.length}`);
for (const p of problems) console.error(`  x ${p}`);
console.log(`cloudflare-headers-check: ${checks} checks, ${problems.length} failed`);
process.exit(problems.length ? 1 : 0);
