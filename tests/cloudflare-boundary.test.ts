import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import sitemap from "@/app/sitemap";
import { articleNotes } from "@/data/notes";
import { projects } from "@/data/projects";
import { publicRegistry } from "@/data/public-registry";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { ask, buildMatrix, judge, PAGES, readAnswer, readTarget, run, SITE, TOKEN } from "../scripts/cloudflare-boundary.mjs";

// YL-038: the boundary command itself. A made-up site gives every row its right answer (all green); then one thing is
// broken at a time, and each rule must be red once. The run on a real Worker: docs/operations/cloudflare-boundary.md.
const BASE = "http://localhost:3352";
const NOW = new Date("2027-01-04T10:00:00Z");
vi.setConfig({ testTimeout: 30_000 }); // whole pages are read again and again; nothing here measures time
/* eslint-disable @typescript-eslint/no-explicit-any -- rows are plain data of a .mjs file */
type Row = any;
type Raw = { status: number; headers: Record<string, any>; body: Buffer };

const WORDS: Record<string, string> = { ja: "これは試験の文章です", ko: "이것은 시험용 문장입니다", ar: "هذه جملة للتجربة فقط", hi: "यह केवल परीक्षण वाक्य है", "zh-Hans": "这是一个用于测试的句子" };
/** Eight sentences of one page in one language, equally long in all of them. */
const text = (locale: string, key: string) => Array.from({ length: 8 }, (_, i) => "<p>" + (WORDS[locale] ?? "sentence").concat(" ").repeat(20).slice(0, 110) + [locale, key, i].join(" ") + "</p>").join("");
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
const cacheFor = (row: Row) =>
  row.cache === null ? undefined : ["public, max-age=0, must-revalidate", "private, max-age=0, must-revalidate", "private, no-store, max-age=0", "public, max-age=300, must-revalidate", "public, max-age=0, s-maxage=3600, stale-while-revalidate=86400"].find((v) => !row.cache || row.cache.test(v));
let turn = 0;
let matrix: Row[];

function html(row: Row): string {
  const key = row.url;
  const nonce = row.secretPage ? `key${(turn += 1)}x` : "";
  const name = row.product ?? `Title ${key}`;
  const about = `About ${key} in ${row.lang}`;
  const s = row.share && { title: name, description: about, ...row.share };
  const head = [
    `<title>${esc(row.secretPage?.title ?? `${name} · Yula Lab`)}</title>`, '<meta name="robots" content="noindex, nofollow">', `<meta name="description" content="${esc(about)}">`,
    ...(s ? [`<link rel="canonical" href="${row.canonical}">`,
      ...[...SUPPORTED_LOCALES, "x-default"].map((l) => `<link rel="alternate" hreflang="${l}" href="${SITE}${((l === "tr" || l === "x-default" ? "" : `/${l}`) + (row.page === "/" ? "" : row.page))}">`),
      ...["title", "description"].flatMap((f) => [`<meta property="og:${f}" content="${esc(s[f])}">`, `<meta name="twitter:${f}" content="${esc(s[f])}">`]),
      `<meta property="og:image" content="${SITE}${s.image}"><meta name="twitter:image" content="${SITE}${s.image}"><meta name="twitter:card" content="summary_large_image">`,
      `<meta property="og:type" content="${s.type}"><meta property="og:locale" content="${s.language}"><meta property="og:site_name" content="${s.site}">`] : []),
    '<script src="/_next/static/a.js"></script><link rel="stylesheet" href="/_next/static/a.css"><link rel="icon" href="/icon.svg">'.repeat(nonce ? 0 : 1),
    ...(nonce ? [`<script nonce="${nonce}">location.hash</script><style nonce="${nonce}"></style>`] : []),
  ].join("");
  const prefix = row.lang === "tr" ? "" : `/${row.lang}`;
  const demos = (row.demos ?? []).map((d: string) => `<section data-testid="${d}">a demo that can be read</section>`).join("")
    + ((row.demos ?? []).length > 1 ? ["lifeos", "ostinato", "braavolabs"].map((p) => `<div data-testid="lab-demo-card-x"><a href="${prefix}/projects/${p}#dene">x</a></div>`).join("") : '<div id="dene"></div>');
  return `<html lang="${row.lang}" dir="${row.dir}"><head>${head}</head><body><main><h1>${esc(row.secretPage?.heading ?? row.product ?? `Heading ${row.lang}`)}</h1>${text(row.lang, key)}${demos}${(row.secretPage?.buttons ?? []).map((b: string) => `<button id="${b}"></button>`).join("")}</main><noscript>${esc(row.secretPage?.noScript ?? "")}</noscript></body></html>`;
}

function file(row: Row): string {
  if (row.day === "/portfolio-registry.json") return JSON.stringify({ asOf: "2027-01-04", products: publicRegistry.map((p) => ({ slug: p.slug, claims: [{ id: "c", expiresAt: "2027-01-04", statementEn: "x" }], deleteAccountUrl: "https://a.example", deleteAccountExpiresAt: "2027-01-04" })) });
  if (row.url === "/robots.txt") return "User-Agent: *\nAllow: /\nDisallow: /api/\n";
  if (row.day === "/version.json") return JSON.stringify({ sha: "a".repeat(40), builtAt: "2027-01-04T09:00:00.000Z" });
  if (row.day === "/sitemap.xml") return sitemap().map((e) => `<url><loc>${e.url}</loc><lastmod>2027-01-04</lastmod></url>`).join("");
  if (row.day?.includes("rss")) return "<item><pubDate>Mon, 04 Jan 2027 12:00:00 GMT</pubDate>";
  return "x";
}

/** The right answer of a row. */
function good(row: Row): Raw {
  const png = Buffer.alloc(6000);
  png.write("PNG", 1);
  png.writeUInt32BE(1200, 16);
  png.writeUInt32BE(630, 20);
  if (row.group === "part") return { status: 200, headers: { "content-type": row.url.endsWith(".js") ? "text/javascript" : row.url.endsWith(".css") ? "text/css" : "image/svg+xml" }, body: Buffer.from("x") };
  const page = Boolean(row.lang);
  const body = row.picture ? png : Buffer.from(page ? html(row.sameAs ? matrix.find((r) => r.id === row.sameAs) : row) : row.status[0] === 200 ? file(row) : "");
  const nonce = /nonce="(\w+)"/.exec(body.toString("latin1"))?.[1];
  const type = row.group === "not-found" ? "text/html" : row.picture ? "image/png" : page ? "text/html; charset=utf-8" : row.type?.test("application/json") ? "application/json" : row.type?.test("text/plain") ? "text/plain" : row.type?.test("application/rss+xml") ? "application/rss+xml" : row.type ? "application/xml" : "text/plain";
  return {
    status: row.status[0], body,
    headers: {
      "content-type": type, "x-robots-tag": "noindex, nofollow", "referrer-policy": row.secretPage ? "no-referrer" : "strict-origin-when-cross-origin",
      ...(cacheFor(row) ? { "cache-control": cacheFor(row) } : {}), ...(row.location ? { location: row.location } : {}), ...(row.cors ? { "access-control-allow-origin": row.cors } : {}),
      ...(row.cookie ? { "set-cookie": [`NEXT_LOCALE=${row.cookie}; Path=/`] } : {}), ...(nonce ? { "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src ${row.secretPage.connect}` } : {}),
    },
  };
}

let rows: Row[];
const find = (id: string): Row => {
  const row = rows.find((r) => r.id === id);
  if (!row) throw new Error(`no row ${id}`);
  return row;
};
const COMMIT = "a".repeat(40);
const rules = (row: Row, all = rows) => [...new Set(judge(row, { rows: all, now: NOW, profile: "preview", commit: COMMIT }).map(([rule]: [string, string]) => rule))].sort();
/** The rules that turn red when the answer of `id` is changed. */
function broken(id: string, change: (raw: Raw) => Raw | void) {
  const row = find(id);
  const raw = good(row);
  const next = change(raw) ?? raw;
  const answer: Row = readAnswer(next);
  answer.target = next.headers.location ?? undefined;
  if (row.final) answer.final = 200;
  const copy = { ...row, answer };
  return rules(copy, rows.map((r) => (r === row ? copy : r)));
}
const edit = (from: string | RegExp, to: string | ((all: string) => string)) => (raw: Raw) => {
  const before = raw.body.toString();
  const after = before.replace(from, to as string);
  if (after === before) throw new Error(`nothing changed: ${from}`);
  return { ...raw, body: Buffer.from(after) };
};
const header = (name: string, value: any) => (raw: Raw) => ({ ...raw, headers: { ...raw.headers, [name]: value } });

beforeAll(async () => {
  matrix = await buildMatrix();
  rows = await run(BASE, { rows: matrix, now: NOW, profile: "preview", commit: COMMIT, get: async (_base: string, url: string, row: Row) => (url === row.url ? good(row) : { status: 200, headers: {}, body: Buffer.alloc(0) }) });
}, 300_000);

describe("the matrix", () => {
  it("is green on a right site", () => {
    expect(rows.flatMap((r) => r.problems.map((p: string[]) => `${r.id}: ${p.join(" ")}`))).toEqual([]);
  });

  it("has one row per name and holds every part of the boundary", () => {
    expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length);
    const count = (g: string) => rows.filter((r) => r.group === g).length;
    expect(count("page")).toBe(PAGES.length * 14);
    expect(count("verification")).toBe(2 * (14 + 3 * 3 + 1));
    expect(count("demo")).toBe(3 * 4 * 3);
    for (const g of ["picture", "links", "device", "language", "redirect", "canonical-alias", "not-found", "not-found-bare", "static-file", "api", "part"]) expect(count(g), g).toBeGreaterThan(0);
    for (const l of SUPPORTED_LOCALES) expect(rows.some((r) => r.url === `/${l}/links` && r.location.endsWith(`?lang=${l}`)), l).toBe(true);
  });

  it("knows the cache rule of every address, and every product and note", () => {
    expect(rows.filter((r) => r.group !== "part" && r.cache === undefined).map((r) => r.id)).toEqual([]);
    for (const p of [...projects.map((x) => `/projects/${x.slug}`), ...articleNotes.map((x) => `/notes/${x.slug}`)]) expect(PAGES).toContain(p);
  });

  it("holds every page file of the site", () => {
    const dir = path.resolve(__dirname, "../src/app/[locale]");
    const routes = readdirSync(dir, { recursive: true }).map(String).filter((f) => /(^|\/)(page|route)\.tsx?$/.test(f) && !/^prototype\/|\[\.\.\.rest\]/.test(f)).map((f) => `/${f.replace(/\/?(page|route)\.tsx?$/, "")}`);
    expect(routes.length).toBeGreaterThan(20);
    for (const route of routes) {
      const like = new RegExp(`^${route.replace(/\[\w+\]/g, "[^/]+")}$`);
      expect(rows.some((r) => like.test(r.url)), `${route} is in no row`).toBe(true);
    }
  });

  it("holds every address the links site gives a visitor without script", () => {
    // Read in the links repository on 2026-12-22: home, privacy and the seven products, in 14 languages.
    for (const page of ["/", "/privacy", ...["braavolabs", "lifeos", "gravita", "lissom", "jablab", "ostinato", "choreia"].map((s) => `/projects/${s}`)]) expect(PAGES).toContain(page);
  });
});

describe("each fault is red", () => {
  const PAGE = "page /de/privacy/lifeos";
  const SECRET = "verification /en/motion/consent";
  const FAULTS: Record<string, () => string[]> = {
    answer: () => rules({ ...find(PAGE), answer: undefined }),
    status: () => broken(PAGE, (r) => ({ ...r, status: 500 })),
    location: () => broken("links /ar/links", header("location", "https://links.example/?lang=ar")),
    final: () => { const row = find("canonical-alias /tr/support"); return rules({ ...row, answer: { ...row.answer, final: 404 } }); },
    cache: () => broken("page /support", header("cache-control", "public, s-maxage=31536000")),
    stored: () => broken(SECRET, header("cf-cache-status", "HIT")),
    type: () => broken("static-file /robots.txt", header("content-type", "text/html")),
    cors: () => broken("static-file /portfolio-registry.json", header("access-control-allow-origin", "*")),
    cookie: () => broken("links link that names Turkish, German browser: Turkish, and remembered", header("set-cookie", undefined)),
    search: () => broken(PAGE, header("x-robots-tag", undefined)),
    picture: () => broken("picture /opengraph-image/ar.png", (r) => { r.body.writeUInt32BE(600, 16); }),
    token: () => broken("demo /en/lab, token in the query", edit("</main>", `${TOKEN}</main>`)),
    html: () => broken(PAGE, edit("<html ", '<html id="__next_error__" ')),
    lang: () => broken(PAGE, edit('lang="de"', 'lang="en"')),
    dir: () => broken("page /ar/privacy", edit('dir="rtl"', 'dir="ltr"')),
    demo: () => broken("page /ar/projects/lifeos", edit("lifeos-decision-demo", "nothing")),
    referrer: () => broken(SECRET, header("referrer-policy", "origin")),
    canonical: () => broken(PAGE, edit(`rel="canonical" href="${SITE}/de/`, `rel="canonical" href="${SITE}/`)),
    languages: () => broken(PAGE, edit(/<link rel="alternate" hreflang="ko"[^>]*>/, "")),
    title: () => broken(PAGE, edit(/<title>[^<]*/, "<title>")),
    description: () => broken(PAGE, edit(/name="description" content="[^"]*"/, 'name="description" content=""')),
    "share-title": () => broken(PAGE, edit(/property="og:title" content="[^"]*"/, 'property="og:title" content="Yula"')),
    "share-description": () => broken(PAGE, edit(/name="twitter:description" content="[^"]*"/, "")),
    "share-image": () => broken(PAGE, edit(`property="og:image" content="${SITE}`, 'property="og:image" content="')),
    "share-site": () => broken(PAGE, edit(/<meta property="og:site_name"[^>]*>/, "")),
    heading: () => broken(PAGE, edit(/<h1>[^<]*/, "<h1>")),
    text: () => broken(PAGE, edit(/<p>.*<\/p>/, "<div hidden><p>it only comes by script</p></div>")),
    writing: () => broken("page /ja/privacy", edit(/これは試験の文章です/g, "an English sentence")),
    "wrong-language": () => broken(PAGE, (r) => ({ ...r, body: Buffer.from(r.body.toString().replace(/<p>.*<\/p>/, text("en", "/en/privacy/lifeos"))) })),
    empty: () => broken("part /_next/static/a.js", (r) => ({ ...r, body: Buffer.alloc(0) })),
    robots: () => { const row = find("static-file /robots.txt"); return judge({ ...row, answer: { ...row.answer, robots: "User-agent: *\nDisallow: /\n" } }, { rows, now: NOW, profile: "production", commit: COMMIT }).map(([rule]: string[]) => rule); },
    registry: () => broken("static-file /portfolio-registry.json", edit(`"slug":"${publicRegistry[0].slug}"`, '"slug":"other"')),
    action: () => broken(SECRET, edit('<button id="approve"></button>', "")),
    commit: () => broken("static-file /version.json", edit(COMMIT, "b".repeat(40))),
    "no-script": () => broken(SECRET, edit(/<noscript>.*<\/noscript>/, "")),
    nonce: () => broken(SECRET, header("content-security-policy", "default-src 'none'; script-src 'nonce-old'")),
    foreign: () => broken(SECRET, edit("</main>", '<img src="https://example.org/x.png"></main>')),
    same: () => broken("demo /en/lab, reload", edit("</main>", "<p>other</p></main>")),
    "day-registry": () => broken("static-file /portfolio-registry.json", edit("2027-01-04", "2027-01-05")),
    "day-expired": () => broken("static-file /portfolio-registry.json", edit('"expiresAt":"2027-01-04"', '"expiresAt":"2027-01-03"')),
    "day-build": () => broken("static-file /version.json", edit("2027-01-04", "2027-01-05")),
    sitemap: () => broken("static-file /sitemap.xml", edit(/<url>.*?<\/url>/, "")),
    "day-sitemap": () => broken("static-file /sitemap.xml", edit("<lastmod>2027-01-04", "<lastmod>2027-01-05")),
    "day-feed": () => broken("static-file /rss.xml", edit("12:00:00", "21:30:00")),
  };

  /** The card of a page as it was before YL-038b: the general one of its language. */
  const home = (raw: Raw, field: "title" | "description"): Raw =>
    ({ ...raw, body: Buffer.from(raw.body.toString().replace(new RegExp(`((?:og|twitter):${field}" content=")[^"]*`, "g"), (_all, start: string) => start + esc(find(PAGE).share.general[field]))) });

  it.each(Object.keys(FAULTS))("%s", (rule) => { expect(FAULTS[rule]()).toContain(rule); });

  it("no rule of the command is left without its fault", () => {
    const source = readFileSync(path.resolve(__dirname, "../scripts/cloudflare-boundary.mjs"), "utf8");
    const named = new Set([...source.matchAll(/(?:say\(|\[)"([a-z-]+)", (?=[^\]]*[`(!=.[])/g)].map((m) => m[1]).filter((r) => !["x-default", "localhost"].includes(r)));
    for (const rule of ["answer", "nonce", "day-feed", "wrong-language"]) expect(named).toContain(rule);
    expect([...named].filter((r) => !(r in FAULTS))).toEqual([]);
  });

  it.each<[string, string, string, (raw: Raw) => Raw | void]>([
    ["a script without the key", SECRET, "nonce", edit("</main>", "<script>1</script></main>")],
    ["a wider script rule", SECRET, "nonce", (r) => header("content-security-policy", r.headers["content-security-policy"].replace("; style-src", " 'unsafe-inline'; style-src"))(r)],
    ["a script that may ask nobody", SECRET, "action", (r) => header("content-security-policy", r.headers["content-security-policy"].replace(/connect-src .*/, "connect-src 'none'"))(r)],
    ["an empty script on a verification page", SECRET, "action", edit("location.hash", "")],
    ["text that only shows with script", PAGE, "text", edit("<main>", '<main style="display: none">')],
    ["two of eight sentences still in English", PAGE, "wrong-language", (r) => { const english = text("en", "/en/privacy/lifeos").split("</p>"); return { ...r, body: Buffer.from(r.body.toString().replace(/<p>[^<]* 0<\/p><p>[^<]* 1<\/p>/, `${english[0]}</p>${english[1]}</p>`)) }; }],
    ["a feed without a note", "static-file /rss.xml", "day-feed", edit("<item>", "")],
    ["a lost page as plain text", "not-found /en/yula-404-contract", "type", header("content-type", "text/plain")],
    ["another title on a verification page", SECRET, "title", edit(/<title>[^<]*/, "<title>Yula Lab")],
    ["another heading on a verification page", SECRET, "heading", edit(/<h1>[^<]*/, "<h1>Yula Lab")],
    ["an old answer of a shared cache", SECRET, "stored", header("age", "12")],
    ["a demo that waits for script", "page /en/lab", "demo", edit(/<section.*<\/section>/, (all) => `<div hidden>${all}</div>`)],
    ["a demo without a link", "page /en/lab", "demo", edit("/en/projects/ostinato#dene", "/en")],
    ["an empty demo", "page /en/projects/lifeos", "demo", edit("a demo that can be read", "")],
    ["the whole address goes to other sites", "demo /en/lab, token in the query", "referrer", header("referrer-policy", "unsafe-url")],
    ["a script of another host on a public page", PAGE, "foreign", edit("</main>", '<script src="https://example.org/x.js"></script></main>')],
    ["an English heading left over", PAGE, "wrong-language", edit(/<h1>[^<]*/, "<h1>Heading en")],
    ["an English title left over", PAGE, "wrong-language", edit(/<title>[^<]*/, "<title>Title /en/privacy/lifeos · Yula Lab")],
    ["the title of the home page when shared", PAGE, "share-title", (r) => home(r, "title")],
    ["the text of the home page when shared", PAGE, "share-description", (r) => home(r, "description")],
    ["no title of its own at all", PAGE, "share-title", (r) => home({ ...r, body: Buffer.from(r.body.toString().replace(/<title>[^<]*/, () => `<title>${esc(find(PAGE).share.general.title)}`)) }, "title")],
    ["no text of its own at all", PAGE, "share-description", (r) => home({ ...r, body: Buffer.from(r.body.toString().replace(/name="description" content="[^"]*"/, () => `name="description" content="${esc(find(PAGE).share.general.description)}"`)) }, "description")],
    ["the home page under another title when shared", "page /de", "share-title", edit(/property="og:title" content="[^"]*"/, 'property="og:title" content="Title /de"')],
    ["a product page without its language when shared", "page /de/projects/lifeos", "share-site", edit(/<meta property="og:locale"[^>]*>/, "")],
    ["a card of the wrong kind", PAGE, "share-site", edit('property="og:type" content="website"', 'property="og:type" content="profile"')],
    ["a product page under another name", "page /de/projects/lifeos", "heading", edit(/<h1>[^<]*/, "<h1>Ostinato")],
    ["a script answered with a page", "part /_next/static/a.js", "type", header("content-type", "text/html")],
    ["a missing style", "part /_next/static/a.css", "status", (r) => ({ ...r, status: 404 })],
    ["a build that names no commit", "static-file /version.json", "commit", edit(`"${COMMIT}"`, "null")],
  ])("also red: %s", (_name, id, rule, change) => { expect(broken(id, change)).toContain(rule); });

  it("a site open for search: closed pages are red, and an open preview is", () => {
    const judged = (row: Row, headers: Record<string, string | undefined>, profile: string) => judge({ ...row, answer: { ...row.answer, robots: "", headers: { ...row.answer.headers, ...headers } } }, { rows, now: NOW, profile, commit: COMMIT }).map(([rule]: string[]) => rule);
    expect(judged(find(PAGE), {}, "production")).toContain("search");
    expect(judged(find(PAGE), { "x-robots-tag": undefined }, "production")).not.toContain("search");
    expect(judged(find(SECRET), { "x-robots-tag": undefined }, "production")).toContain("search");
  });

  it("much more text in one language does not turn the others red", () => {
    const longer = find("page /fr/contact");
    const all = rows.map((r) => (r === longer ? { ...r, answer: { ...r.answer, page: { ...r.answer.page, length: r.answer.page.length * 5 } } } : r));
    for (const row of all.filter((r) => r.page === "/contact")) expect(rules(row, all), row.id).toEqual([]);
  });

  it("a second visit with the same page key is a stored answer", () => {
    const first = find(SECRET);
    const again = find("verification /en/motion/consent, reload");
    expect(rules({ ...again, answer: first.answer })).toEqual(["nonce"]);
  });

  it("a verification page from a ready file: the fingerprints of its own text are green, anything else is red (YL-092)", () => {
    const print = (text: string) => `'sha256-${createHash("sha256").update(text).digest("base64")}'`;
    const ready = (change: (body: string) => string = (b) => b, script = print("location.hash")) => (r: Raw): Raw => ({
      ...r, body: Buffer.from(change(r.body.toString().replace(/ nonce="[^"]*"/g, ""))),
      headers: { ...r.headers, "content-security-policy": `default-src 'none'; script-src ${script}; style-src ${print("")}; connect-src ${find(SECRET).secretPage.connect}` },
    });
    expect(broken(SECRET, ready())).toEqual([]);
    expect(broken("verification /en/motion/consent, reload", ready())).not.toContain("nonce");
    for (const change of [ready((b) => b.replace("location.hash", "location.hash ")), ready((b) => b.replace("</main>", "<script>1</script></main>")), ready((b) => b.replace("<style>", "<style>a{}")),
      ready(undefined, `${print("location.hash")} 'unsafe-inline'`), ready(undefined, `${print("location.hash")} ${print("1")}`), ready(undefined, "'none'")]) expect(broken(SECRET, change)).toEqual(["nonce"]);
  });

  it("the token in a redirect to anywhere is red too", () => {
    expect(broken("canonical-alias /tr/support", header("location", `/support?token=${TOKEN}`))).toContain("token");
  });
});

describe("what the command may ask", () => {
  it.each([[["local"], `http://localhost:3352`], [["http://localhost:3351"], "http://localhost:3351"], [["--remote", "https://x.example.workers.dev"], "https://x.example.workers.dev"]])("%j is allowed", (argv, base) => {
    expect(readTarget(argv).base).toBe(base);
  });

  it.each([[[]], [["https://yulalab.com"]], [["http://192.168.1.4:3000"]], [["http://localhost.example.org"]], [["--remote", "http://x.example"]], [["--remote", "https://user:pw@x.example"]], [["--remote", "https://x.example/path"]],
    [["https://localhost:1"]], [["--remote"]], [["local", "--remote", "https://x.example"]], [["local", "--force"]], [["local", "--report"]]])("%j is refused", (argv) => {
    expect(() => readTarget(argv)).toThrow();
  });

  it("sends GET and HEAD only, to that host only, and no header that could hold a secret", async () => {
    const seen: string[] = [];
    const server = http.createServer((req, res) => { seen.push(`${req.method} ${req.url} ${req.headers["accept-language"]} ${Object.keys(req.headers).sort().join()}`); res.end("ok"); });
    await new Promise<void>((r) => { server.listen(0, "127.0.0.1", r); });
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    try {
      expect((await ask(base, "/a?x=1", {})).status).toBe(200);
      for (const [url, options] of [["https://example.org/", {}], ["//example.org/", {}], ["/a", { method: "POST" }], ["/a", { headers: { authorization: "x" } }], ["/a", { headers: { cookie: "session=1" } }]] as const) {
        expect(() => ask(base, url, options)).toThrow();
      }
    } finally { server.close(); }
    expect(seen).toEqual(["GET /a?x=1 tr accept-language,connection,host"]);
    for (const row of rows) expect([undefined, "HEAD"], row.id).toContain(row.method);
  });

  it("a redirect to another host is read and never followed", async () => {
    const asked: string[] = [];
    const [row] = await run(BASE, { rows: [{ ...find("links /links"), final: 200 }], now: NOW, profile: "preview", commit: COMMIT, get: async (_b: string, url: string, r: Row) => { asked.push(url); return good(r); } });
    expect(asked).toEqual(["/links"]);
    expect(row.answer.target).toBe("https://links.yulalab.com/");
  });
});
