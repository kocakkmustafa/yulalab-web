// YL-033: runs a finished `pnpm cf:build` in local `wrangler dev` (no login, no deploy) and checks headers,
// cookies and cache of every kind of answer, from the asset layer and from the Worker, the two private
// verification pages with a made-up token, and what the uploaded folder holds. After cf:build:
//   node scripts/cloudflare-headers-check.mjs        exit 0 = every check passed
// The table it proves: docs/cloudflare-preview.md, "Response classes".
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SUPPORTED_LOCALES } from "../src/i18n/locales.ts";
import { copyBuild, get, serve } from "./cloudflare-local.mjs";
import { generate, listStaticPages, siteWideHeaders } from "./cloudflare-static-config.mjs";

process.env.NODE_ENV = "production"; // next.config.mjs relaxes the CSP in development
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const work = path.join(root, ".wrangler/headers-check");
const { headers: config, redirectsFile } = await generate();
const SITE = Object.entries(siteWideHeaders(config, { preview: true }));
const TOKEN = "c0ffee42".repeat(8); // made up
const JSON_POST = [{ "content-type": "application/json", origin: "https://yulalab.com" }, "POST"];
const VISITORS = [{}, { cookie: "NEXT_LOCALE=de" }, { "accept-language": "en-US,en;q=0.9" }, { "accept-language": "tr" }];

// class -> addresses. An entry is a path, or [path, headers, method, body].
const CLASSES = {
  "file (assets)": ["/icon.svg", "/portfolio-registry.json", "/manifest.webmanifest", "/brand/yulalab-banner.png", "/.well-known/security.txt"],
  "page (assets)": ["/en", "/de/privacy", "/zh-Hans/projects/lifeos", ["/en/privacy", { rsc: "1" }]],
  "redirect (assets)": ["/projects/burunfarki", "/case-studies/x", "/en/", "/delete-account/braavolabs"],
  "wrong method (assets)": [["/en", {}, "POST", "x"]],
  "page (Worker)": ["/", "/privacy", "/contact", "/lab", ["/privacy", { rsc: "1" }], ["/", {}, "HEAD"], ["/", {}, "POST", "x"]],
  "file (Worker)": ["/robots.txt", "/sitemap.xml", "/version.json", "/rss.xml", "/rss/en.xml"],
  "redirect (Worker)": ["/tr", "/tr/privacy", "/EN/privacy", "/links", "/en/links", "/privacy/", "/studio", "/en/studio", "/en/projects/burunfarki/", "//evil.example/x"],
  API: ["/api/health", "/api/health/deep", "/api/challenge?purpose=lead", "/api/leads", "/api/events", "/api/data-request", "/api/data-request/complete", "/api/mail", "/api/purge",
    ["/api/leads", ...JSON_POST, "{}"], ["/api/events", ...JSON_POST, "{}"], ["/api/data-request", ...JSON_POST, JSON.stringify({ token: TOKEN })], ["/api/leads", {}, "OPTIONS"]],
  "404 and 400 (Worker)": ["/yok-boyle", "/en/yok-boyle", "/sv/privacy", "/x.txt", "/api/none", "/_next/static/none.js", "/%ff", "/_next/data/x/index.json", "/_next/image?url=%2Ficon.svg&w=64&q=75"],
  // Build output and settings that must never have an address.
  "not reachable": ["/_headers", "/_redirects", "/.env", "/worker.js", "/site-worker.js", "/answer-rules.mjs", "/wrangler.json", "/.next/BUILD_ID", "/server-functions/default/handler.mjs", "/_next/static/chunks/main.js.map", "/.open-next/worker.js"],
  "private page": ["/data-request/verify", "/motion/consent"].flatMap((p) => [p, `/en${p}`, `/tr${p}`, `/EN${p}`, `${p}/`, `/${p.slice(1).replace("/", "%2F")}`, `${p}?token=${TOKEN}`, `${p}/?token=${TOKEN}`,
    `/tr${p}?token=${TOKEN}`, [p, {}, "HEAD"], [p, {}, "POST", `token=${TOKEN}`], [p, { rsc: "1" }]]),
};

const problems = [];
let checks = 0;
const check = (ok, text) => { checks += 1; if (!ok) problems.push(text); };
// RFC 9111: may a shared cache keep it? Said so, or by default for these statuses when nothing is said.
const shareable = (r, method) => /^(GET|HEAD)$/.test(method) && !/no-store|private/.test(r.headers["cache-control"] ?? "")
  && (/public|s-maxage/.test(r.headers["cache-control"] ?? "") || [200, 203, 204, 300, 301, 308, 404, 405, 410, 414, 501].includes(r.status));
const table = [];

function judge(kind, key, method, r) {
  const h = r.headers;
  const isPrivate = kind === "private page";
  for (const [name, value] of SITE) {
    const got = h[name.toLowerCase()];
    // Embeddable files (and answers at their addresses) carry no CORP: the rule of next.config.mjs.
    if (name === "Cross-Origin-Resource-Policy" && got === undefined && (kind.startsWith("file") || /^\S+ \/_next\/static\//.test(key))) continue;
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
        judge(kind, `${method} ${url}${headers.rsc ? " (rsc)" : ""} ${JSON.stringify(visitor)}`, method, r);
        answers.push(r);
        seen.add(`${r.status} · ${r.headers["cache-control"] ?? "-"} · Vary ${r.headers.vary ? "RSC" : "-"} · cookie ${r.headers["set-cookie"] ? "yes" : "no"}`);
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
const assets = path.join(out, "assets");
const files = readdirSync(assets, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.relative(assets, path.join(e.parentPath, e.name)));
for (const f of files) {
  check(tracked.has(f) || pages.has(f) || /^(_next\/static|_img|og|opengraph-image|cdn-cgi\/_next_cache)\/|^(BUILD_ID|_headers|_redirects)$/.test(f), `unexpected file in the upload: ${f}`);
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
