// YL-038: the boundary matrix. One list of addresses with what each must answer, played against a running Worker:
//   node --import tsx scripts/cloudflare-boundary.mjs local [--production]      serves the finished .open-next itself
//   node --import tsx scripts/cloudflare-boundary.mjs http://localhost:3351     a server that already runs here
//   node --import tsx scripts/cloudflare-boundary.mjs --remote https://<preview address>
// More: --production (the build may be indexed), --report <file.json>. Exit 0 = every row green.
// Only GET and HEAD, no secret, no form, no mail; a redirect to another host is read, never followed.
// What each group proves, and what other checks prove already: docs/operations/cloudflare-boundary.md.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { JSDOM } from "jsdom";
import { LANGUAGE_CASES, STATIC_FILES, STATIC_PAGES, URL_MATRIX, VERIFICATION_ROUTES } from "../tests/fixtures/url-matrix.ts";
import { ogImagePath } from "../src/app/opengraph-image/paths.ts";
import * as sitemapFile from "../src/app/sitemap.ts";
import { LAB_DEMOS } from "../src/data/lab-demos.ts";
import { MOTION_CONSENT_ENDPOINT } from "../src/data/motion-consent-config.ts";
import { MOTION_CONSENT_COPY } from "../src/data/motion-consent-copy.ts";
import { getProjectBySlug } from "../src/data/projects/index.ts";
import { VERIFICATION_COPY } from "../src/data/verification-copy.ts";
import { DEFAULT_LOCALE, ENGLISH_PREFIX_STATUS, localePath, OG_LOCALES, SUPPORTED_LOCALES } from "../src/i18n/locales.ts";
import { localized } from "../src/lib/localized.ts";
import { siteDate } from "../src/lib/public-registry.ts";
import { publicRegistry } from "../src/data/public-registry.ts";
import { copyBuild, get as askLocal, PORT, serve } from "./cloudflare-local.mjs";
import { judgeSearch } from "./cloudflare-proof.mjs";

// tsx hands a TypeScript default export over one level deeper than vitest does.
const sitemap = sitemapFile.default.default ?? sitemapFile.default;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const SITE = "https://yulalab.com";
export const HUB = "https://links.yulalab.com/";
export const TOKEN = "b0a7da7e".repeat(8); // made up; the shape of a real one
const MOBILE = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1";
const SITE_NAME = "Yula Lab";
const TITLE_END = ` · ${SITE_NAME}`; // the title template of the layout
const THREE = ["tr", "en", "ar"];
const FEEDS = ["/rss.xml", "/rss/en.xml"];
const dirOf = (locale) => (locale === "ar" ? "rtl" : "ltr");
const siteUrl = (locale, page) => `${SITE}${localePath(locale, page) === "/" ? "" : localePath(locale, page)}`;

// Cache rules by kind of answer (docs/cloudflare-preview.md, "Response classes"). null = the header must be absent.
const CACHE = {
  file: /^public, max-age=0, must-revalidate$/, // files and every page: the same for everybody
  never: /(^|, )no-store(,|$)/,
  registry: /^public, max-age=300, must-revalidate$/,
  feed: /^public, max-age=0, s-maxage=3600, stale-while-revalidate=86400$/,
  none: null,
};

/** Every public page without its language: what the sitemap lists, and the pages registered elsewhere. */
export const PAGES = [...new Set([...sitemap().map((e) => new URL(e.url).pathname).filter((p) => !SUPPORTED_LOCALES.some((l) => p === `/${l}` || p.startsWith(`/${l}/`))), ...STATIC_PAGES])];

/**
 * Name, text and picture on a shared link. `own`: the page's own title and description, read from the same answer; only
 * the home page shows the `general` ones of the site. A product says more there than in its title.
 */
async function shareCard(page, locale) {
  const project = page.startsWith("/projects/") ? getProjectBySlug(page.slice("/projects/".length)) : undefined;
  const { site } = (await import(`../messages/${locale}.json`, { with: { type: "json" } })).default;
  const all = { own: page !== "/", general: { title: site.title, description: site.description }, image: ogImagePath(locale), type: "website", language: OG_LOCALES[locale], site: SITE_NAME };
  if (project) return { ...all, title: `${project.name} — ${localized(project.tagline, locale)}`, description: localized(project.description, locale), image: `/og/projects/${project.slug}.png` };
  return all.own ? all : { ...all, ...all.general };
}

// The Braavolabs page shows its plan demo; the run demo opens only from its card in the Lab.
const PRODUCT_DEMO = { "lifeos-decision": "lifeos-decision-demo", "ostinato-rhythm": "ostinato-rhythm-demo", "braavolabs-run": "braavolabs-plan-demo" };
// Main words that are the same in English and in one more language; anywhere else that is English text left over.
const SAME_WORD = { "/contact": ["fr"], "/support": ["de"] };
/** Which demos a page must show, as the attribute its first answer carries. */
const demosOf = (page) => LAB_DEMOS.flatMap((d) => (page === "/lab" ? [`lab-demo-card-${d.id}`] : page === `/projects/${d.slug}` ? [PRODUCT_DEMO[d.id]] : []));

/**
 * The matrix as data. Fields every row has: group, url, status, cache, script ("not needed": the first answer is
 * complete; "for the action": it is readable, a button needs script; "to be read": the text comes by script; "-").
 * Others only where they count: lang, dir, location, final, headers, method, device, sameAs, ...
 */
export async function buildMatrix() {
  const rows = [];
  const add = (group, url, row) => rows.push({ id: `${group} ${row.name ?? url}`, group, url, status: [200], cache: CACHE.none, script: "-", ...row });
  const document = (locale) => ({ lang: locale, dir: dirOf(locale) });
  /** The page of an address is the same for everybody, whatever the browser speaks and whatever is saved. */
  const samePage = (locale, page) => ({ ...document(locale), cache: CACHE.file, script: "not needed", sameAs: `page ${localePath(locale, page)}` });

  for (const page of PAGES) {
    for (const locale of SUPPORTED_LOCALES) {
      add("page", localePath(locale, page), {
        ...document(locale), cache: CACHE.file, script: "not needed", page, product: getProjectBySlug(page.replace(/^\/projects\//, ""))?.name, share: await shareCard(page, locale), canonical: siteUrl(locale, page), demos: demosOf(page),
      });
    }
  }
  for (const picture of new Set(rows.map((r) => r.share.image))) add("picture", picture, { cache: CACHE.file, picture: [1200, 630] });
  add("picture", "/brand/yulalab-banner.png", { cache: CACHE.file, picture: true, name: "/brand/yulalab-banner.png (shown when the links site is shared)" });

  // The links site is another host: which of our addresses lead there. The way back: its links are rows of "page".
  for (const [url, lang] of [["/links"], ["/links?returnTo=https://example.org"], ...SUPPORTED_LOCALES.map((l) => [`/${l}/links`, l])]) {
    add("links", url, { status: [308], location: `${HUB}${lang ? `?lang=${lang}` : ""}` });
  }
  add("links", "/links/", { name: "/links/, first the slash, then as above", status: [308], location: "/links" });
  const german = { "accept-language": "de" };
  add("links", "/projects/lifeos", { name: "link of the links site without a language, German browser: English", headers: german, ...samePage("en", "/projects/lifeos") });
  add("links", "/tr/projects/lifeos", { name: "link that names Turkish, German browser: Turkish", headers: german, ...samePage("tr", "/projects/lifeos") });
  add("links", "/projects/lifeos", { name: "link without a language, Turkish saved: the same answer, the page itself moves on", headers: { ...german, cookie: "NEXT_LOCALE=tr" }, ...samePage("en", "/projects/lifeos") });

  // The same address again (reload), and with a token sent to the server, made up or empty. A mail puts the token
  // behind "#", which no server ever sees: what the page then says is asked in a browser (e2e, see the document).
  const visits = (url) => [["reload", url], ["token in the query", `${url}?token=${TOKEN}`], ["empty token in the query", `${url}?token=`]];
  for (const locale of THREE) {
    for (const page of ["/lab", ...LAB_DEMOS.map((d) => `/projects/${d.slug}`)]) {
      const first = localePath(locale, page);
      for (const [name, url] of visits(first)) add("demo", url, { name: `${first}, ${name}`, ...document(locale), cache: CACHE.file, script: "for the action", demos: demosOf(page), sameAs: `page ${first}` });
    }
    for (const page of ["/", "/projects/lifeos", "/privacy", "/support"]) {
      const first = localePath(locale, page);
      add("device", first, { ...document(locale), device: "phone", headers: { "user-agent": MOBILE }, cache: CACHE.file, script: "not needed", sameAs: `page ${first}` });
    }
  }
  for (const route of VERIFICATION_ROUTES) {
    const motion = route === "/motion/consent";
    const copy = motion ? MOTION_CONSENT_COPY : VERIFICATION_COPY;
    // What the page needs to act: its buttons, and the one address its script may ask.
    const action = { buttons: motion ? ["approve", "deny", "deny-confirm"] : ["verify"], connect: motion ? MOTION_CONSENT_ENDPOINT : "'self'" };
    const secret = (locale) => ({ ...document(locale), cache: CACHE.never, script: "for the action", closed: true, secretPage: { title: copy[locale].title, heading: copy[locale].heading, noScript: copy[locale].noScript, ...action } });
    for (const locale of SUPPORTED_LOCALES) {
      const first = localePath(locale, route);
      const row = secret(locale);
      add("verification", first, row);
      if (THREE.includes(locale)) for (const [name, url] of visits(first)) add("verification", url, { ...row, name: `${first}, ${name}`, sameAs: `verification ${first}` });
    }
    // The address in a Turkish mail, opened in a German browser: it stays Turkish. The one in an English mail: one step.
    add("verification", `/tr${route}`, { name: `/tr${route}, German browser`, headers: german, ...secret("tr"), sameAs: `verification /tr${route}` });
    add("verification", `/en${route}`, { status: [ENGLISH_PREFIX_STATUS], location: route, final: 200, cache: CACHE.never, closed: true });
  }

  // An address without a language is English for everybody: neither the browser nor the saved choice changes the answer.
  for (const { from, acceptLanguage } of LANGUAGE_CASES) {
    add("language", from, { name: `${from}, browser "${acceptLanguage}"`, headers: { "accept-language": acceptLanguage }, ...samePage(DEFAULT_LOCALE, from) });
  }
  // The former English address of every page: one step to the one that counts, with what stands behind "?".
  for (const page of PAGES) add("language", `/en${page === "/" ? "" : page}`, { status: [ENGLISH_PREFIX_STATUS], location: page, final: 200 });
  add("language", "/en/support?a=1", { status: [ENGLISH_PREFIX_STATUS], location: "/support?a=1", final: 200 });
  for (const locale of SUPPORTED_LOCALES) {
    const target = samePage(DEFAULT_LOCALE, "/terms");
    add("language", "/terms", { name: `/terms, browser "${locale}"`, headers: { "accept-language": locale }, ...target });
    add("language", "/terms", { name: `/terms, saved choice ${locale}, browser "${locale === "de" ? "fr" : "de"}"`, headers: { "accept-language": locale === "de" ? "fr" : "de", cookie: `NEXT_LOCALE=${locale}` }, ...target });
    add("language", localePath(locale, "/studio"), { status: [307], location: localePath(locale, "/contact"), final: 200, cache: CACHE.never });
  }

  // The contract matrix of WEB-181, without the two kinds that stand above in full. An unknown kind keeps its status.
  for (const e of URL_MATRIX) {
    if (e.kind === "page" || VERIFICATION_ROUTES.some((r) => e.path === localePath(e.locale ?? DEFAULT_LOCALE, r))) continue;
    const cache = { "static-file": e.path === "/portfolio-registry.json" ? CACHE.registry : CACHE.file, redirect: CACHE.none, "canonical-alias": e.worker === "none" || e.firstStatus === 308 ? CACHE.none : CACHE.never, dynamic: CACHE.never, "not-found": CACHE.never, "not-found-bare": CACHE.never, "switched-off": CACHE.never }[e.kind];
    add(e.kind === "dynamic" ? "api" : e.kind, e.path, {
      status: [e.firstStatus].flat(), location: e.location, final: e.finalStatus, cache, ...(e.kind === "not-found" ? { script: "to be read", type: /^text\/html/ } : {}),
      ...(e.kind === "static-file" ? { type: STATIC_FILES.find((f) => f.path === e.path)?.contentType, day: e.path } : {}),
      ...(e.path === "/portfolio-registry.json" ? { cors: HUB.slice(0, -1) } : {}),
    });
  }
  // YL-091: the page every unknown address is answered with; at its own address it is not found either.
  for (const locale of SUPPORTED_LOCALES) add("not-found", localePath(locale, "/page-not-found"), { status: [404], cache: CACHE.never, script: "to be read", type: /^text\/html/ });
  for (const feed of FEEDS) add("static-file", feed, { cache: CACHE.feed, type: /application\/rss\+xml/, day: feed });
  add("static-file", "/robots.txt", { method: "HEAD", name: "HEAD /robots.txt", cache: CACHE.file, type: /text\/plain/ });
  return rows;
}

// ---- reading an answer

const LETTERS = { ja: /[\p{sc=Hira}\p{sc=Kana}\p{sc=Han}]/gu, ko: /\p{sc=Hang}/gu, ar: /\p{sc=Arab}/gu, hi: /\p{sc=Deva}/gu, "zh-Hans": /\p{sc=Han}/gu };
const hash = (text) => createHash("sha256").update(text).digest("hex");
const fingerprint = (e) => `'sha256-${createHash("sha256").update(e.textContent).digest("base64")}'`;

/** What a visitor without script has: the document before any script, without parts that wait for one. */
export function readPage(html) {
  const { document } = new JSDOM(html).window;
  const meta = (key) => document.querySelector(`meta[property="${key}"], meta[name="${key}"]`)?.getAttribute("content") ?? "";
  const link = (rel) => [...document.querySelectorAll(`head link[rel="${rel}"]`)];
  const noScript = [...document.querySelectorAll("noscript")].map((e) => e.textContent).join(" ");
  const partOf = (e) => e.getAttribute("src") ?? e.getAttribute("href");
  const foreign = [...document.querySelectorAll("script[src], link[rel=stylesheet], link[rel=preload], img[src], iframe, form[action]")].length;
  const html0 = document.documentElement;
  const page = {
    lang: html0.getAttribute("lang"), dir: html0.getAttribute("dir"), errorShell: html0.id === "__next_error__",
    title: document.title, description: meta("description"), foreign, noScript,
    canonical: link("canonical").map((e) => e.getAttribute("href")),
    languages: link("alternate").filter((e) => e.hasAttribute("hreflang")).map((e) => [e.getAttribute("hreflang"), e.getAttribute("href")]),
    share: { title: meta("og:title"), description: meta("og:description"), image: meta("og:image"), type: meta("og:type"), language: meta("og:locale"), site: meta("og:site_name") },
    card: { type: meta("twitter:card"), title: meta("twitter:title"), description: meta("twitter:description"), image: meta("twitter:image") },
    nonces: [...document.querySelectorAll("script, style")].map((e) => e.getAttribute("nonce")),
    prints: Object.fromEntries(["script", "style"].map((tag) => [tag, [...document.querySelectorAll(tag)].map(fingerprint).join(" ")])),
    readsToken: [...document.querySelectorAll("script")].some((e) => e.textContent.includes("location.hash")),
    buttons: [...document.querySelectorAll("button[id]")].map((e) => e.id),
    parts: [...new Set([...document.querySelectorAll('script[src], img[src], link[rel="stylesheet"], link[rel="preload"], link[rel="icon"], link[rel="apple-touch-icon"], link[rel="manifest"]')].map(partOf).filter(Boolean))],
  };
  document.querySelectorAll("script, style, noscript, template, [hidden]").forEach((e) => e.remove());
  // Hidden by the element itself; rules in a stylesheet are not read here.
  document.querySelectorAll("[style]").forEach((e) => { if (/(^|;)\s*(display:\s*none|visibility:\s*hidden|opacity:\s*0(\.0+)?\s*(;|$))/.test(e.getAttribute("style"))) e.remove(); });
  page.demos = [...document.querySelectorAll('[data-testid^="lab-demo-card-"], [data-testid$="-demo"]')].filter((e) => e.textContent.trim().length > 20).map((e) => e.getAttribute("data-testid"));
  page.demoLinks = [...document.querySelectorAll('[data-testid^="lab-demo-card-"] a')].map((e) => e.getAttribute("href"));
  page.demoPlace = Boolean(document.getElementById("dene"));
  page.headings = [...document.querySelectorAll("h1")].map((e) => e.textContent.trim());
  // Text of the page itself, not of menu and footer, and only what is marked as written in the page's language.
  const parts = [];
  for (const main of document.querySelectorAll("main")) {
    const walk = document.createTreeWalker(main, 4);
    while (walk.nextNode()) {
      const text = walk.currentNode.textContent.trim();
      if (text && walk.currentNode.parentElement.closest("[lang]")?.getAttribute("lang") === page.lang) parts.push(text);
    }
  }
  page.length = parts.join(" ").length;
  page.sentences = parts.filter((t) => t.length > 30).map((t) => hash(t).slice(0, 12));
  const letters = parts.join("").match(/\p{L}/gu)?.length ?? 0;
  page.writing = LETTERS[page.lang] && letters ? (parts.join("").match(LETTERS[page.lang])?.length ?? 0) / letters : null;
  return page;
}

/** Keeps of one answer what the rules need, so that hundreds of pages do not stay in memory. */
export function readAnswer({ status, headers, body }) {
  const type = headers["content-type"] ?? "";
  const text = /^image\//.test(type) ? "" : body.toString("utf8");
  const page = /text\/html/.test(type) && text ? readPage(text) : undefined;
  const plain = (page?.nonces ?? []).reduce((t, n) => (n ? t.replaceAll(n, "") : t), text);
  const { location, ...others } = headers;
  return {
    status, headers, page, size: body.length, same: hash(plain), robots: text.slice(0, 40_000), token: `${text}${JSON.stringify(others)}`.includes(TOKEN) || Boolean(location?.includes(TOKEN)),
    text: page ? undefined : text,
    ...(type === "image/png" && body.length > 24 && body.subarray(1, 4).toString() === "PNG" ? { png: [body.readUInt32BE(16), body.readUInt32BE(20)] } : {}),
  };
}

// ---- judging it

const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d));

/** What depends on the day. `now` is given, never read here; the day is the one in Istanbul. */
export function judgeDay(file, text, now) {
  const today = siteDate(now);
  const out = [];
  if (file === "/portfolio-registry.json") {
    const { asOf, products } = JSON.parse(text);
    if (!isDay(asOf) || asOf > today) out.push(["day-registry", `made for ${asOf}, today is ${today}`]);
    if (products.map((p) => p.slug).sort().join() !== publicRegistry.map((p) => p.slug).sort().join()) out.push(["registry", `${products.length} products, this checkout has ${publicRegistry.length}, or others`]);
    for (const product of products) {
      for (const c of product.claims) if (c.expiresAt && c.expiresAt < today && (c.statementTr || c.statementEn || c.figures || c.publishableAsPresentTense)) out.push(["day-expired", `${product.slug}: ${c.id} ended ${c.expiresAt} and is still told; a new export and build is due`]);
      // Made after its end the pages leave the address out already; made before, they still show it.
      const end = product.deleteAccountExpiresAt;
      if (/^https/.test(product.deleteAccountUrl ?? "") && (!end || (asOf <= end && end < today))) out.push(["day-expired", `${product.slug}: the outside deletion address ended ${end}; a new build takes it off the pages`]);
    }
  } else if (file === "/version.json") {
    const { builtAt } = JSON.parse(text);
    if (!(Date.parse(builtAt) <= now.getTime())) out.push(["day-build", `built at ${builtAt}`]);
  } else if (file === "/sitemap.xml") {
    const listed = [...text.matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1]).sort();
    const wanted = sitemap().map((e) => e.url).sort();
    if (JSON.stringify(listed) !== JSON.stringify(wanted)) out.push(["sitemap", `${listed.length} addresses, this checkout has ${wanted.length}, or others`]);
    const days = [...text.matchAll(/<lastmod>([^<]*)<\/lastmod>/g)].map((m) => m[1]);
    const wrong = days.filter((d) => !isDay(d) || d > today);
    if (!days.length || wrong.length) out.push(["day-sitemap", days.length ? `lastmod ${wrong[0]}` : "no day in it"]);
  } else if (FEEDS.includes(file)) {
    const dates = [...text.matchAll(/<(?:pubDate|lastBuildDate)>([^<]*)</g)].map((m) => m[1]);
    const wrong = dates.filter((d) => !/ 12:00:00 GMT$/.test(d) || !(siteDate(new Date(d)) <= today));
    if (!/<item>/.test(text) || wrong.length) out.push(["day-feed", wrong[0] ?? "no note in it"]);
  }
  return out;
}

function judgePage(row, page, rows) {
  const out = [];
  const say = (rule, ok, text) => { if (!ok) out.push([rule, text]); };
  const wanted = Object.fromEntries([...SUPPORTED_LOCALES.map((l) => [l, siteUrl(l, row.page)]), ["x-default", siteUrl(DEFAULT_LOCALE, row.page)]]);
  say("canonical", page.canonical.length === 1 && page.canonical[0] === row.canonical, page.canonical.join(" ") || "none");
  say("languages", JSON.stringify([...page.languages].sort()) === JSON.stringify(Object.entries(wanted).sort()), `${page.languages.length} counterparts, or a wrong address`);
  say("title", page.title.trim().length > 3, `"${page.title}"`);
  say("description", page.description.length >= 10, `"${page.description}"`);
  // A page without a title of its own has the one of the site, which does not end in its name like this.
  const own = { title: page.title.endsWith(TITLE_END) ? page.title.slice(0, -TITLE_END.length) : undefined, description: page.description };
  for (const field of ["title", "description"]) {
    const expected = row.share[field] ?? own[field];
    say(`share-${field}`, page.share[field] === expected && page.card[field] === expected && !(row.share.own && expected === row.share.general[field]), `"${page.share[field].slice(0, 80)}", "${page.card[field].slice(0, 80)}"`);
  }
  for (const field of ["type", "language", "site"]) say("share-site", page.share[field] === row.share[field], `${field} "${page.share[field]}", expected "${row.share[field]}"`);
  say("share-image", page.share.image === `${SITE}${row.share.image}` && page.card.image === page.share.image && page.card.type === "summary_large_image", `${page.share.image}, ${page.card.image}, ${page.card.type}`);
  say("heading", page.headings.length === 1 && (row.product ? page.headings[0] === row.product : page.headings[0] !== ""), `${page.headings.length} main headings, "${page.headings[0] ?? ""}"`);
  if (row.product) say("title", page.title.startsWith(row.product), `"${page.title}"`);
  // Against the same page in the other languages: a missing part, or text of another language under this one's name.
  const siblings = rows.filter((r) => r.group === "page" && r.page === row.page && r !== row).map((r) => [r, r.answer?.page]).filter(([, p]) => p);
  // Measured 2026-12-22 against the middle length of the 14: at least 0.77, Japanese, Korean and Chinese 0.33.
  const lengths = [page.length, ...siblings.map(([, p]) => p.length)].sort((a, b) => a - b);
  const least = Math.max(200, lengths[Math.floor(lengths.length / 2)] * (["ja", "ko", "zh-Hans"].includes(row.lang) ? 0.28 : 0.65));
  say("text", page.length >= least, `${page.length} characters without script, at least ${Math.round(least)} expected`);
  if (LETTERS[row.lang]) say("writing", page.writing >= 0.35, `${Math.round((page.writing ?? 0) * 100)} % in its own writing`);
  // A sentence that most languages share is a name or a quotation; one that few share is text left in another language
  // (measured: at most 2 % of a page). All of it alike is wrong in any case.
  const spread = new Map();
  for (const p of [page, ...siblings.map(([, q]) => q)]) for (const s of new Set(p.sentences)) spread.set(s, (spread.get(s) ?? 0) + 1);
  for (const [r, p] of siblings) {
    const both = page.sentences.filter((s) => p.sentences.includes(s));
    const few = both.filter((s) => spread.get(s) <= SUPPORTED_LOCALES.length / 2).length / (page.sentences.length || 1);
    const shared = both.length / (page.sentences.length || 1);
    const english = r.lang === "en" && !row.product && !SAME_WORD[row.page]?.includes(row.lang) && (page.title === p.title || page.headings[0] === p.headings[0]);
    if (shared > 0.4 || few > 0.1 || english || page.description === p.description || page.share.description === p.share.description) { say("wrong-language", false, `same text as ${r.url}`); break; }
  }
  return out;
}

/** Everything wrong with the answer of one row, as [rule, text]. `rows` carry their answers. */
export function judge(row, { rows = [row], now, profile = "preview", commit }) {
  const { answer } = row;
  if (!answer) return [["answer", row.failure ?? "no answer"]];
  const { status, headers: h, page } = answer;
  const out = [];
  const say = (rule, ok, text) => { if (!ok) out.push([rule, text]); };
  say("status", row.status.includes(status), `${status}, expected ${row.status.join(" or ")}`);
  say("location", (row.location ?? null) === (answer.target ?? null), `leads to ${answer.target ?? "nothing"}, expected ${row.location ?? "no redirect"}`);
  if (row.final) say("final", answer.final === row.final, `the target answers ${answer.final}`);
  const cache = h["cache-control"] ?? "";
  if (row.cache !== undefined) say("cache", row.cache ? row.cache.test(cache) : cache === "", `Cache-Control "${cache}"`);
  // An answer for one visitor must not come out of a store (Cloudflare says HIT and gives an age).
  if (/no-store|private/.test(cache) || row.cache === CACHE.never) say("stored", !/HIT|STALE|UPDATING|REVALIDATED/i.test(h["cf-cache-status"] ?? "") && !(Number(h.age) > 0), `from a cache: ${h["cf-cache-status"] ?? ""} age ${h.age ?? ""}`);
  if (row.type) say("type", row.type.test(h["content-type"] ?? ""), `Content-Type ${h["content-type"]}`);
  if (row.cors) say("cors", h["access-control-allow-origin"] === row.cors, `readable for ${h["access-control-allow-origin"]}`);
  // The language is saved by the visitor's own tap, in the page; an answer never does it.
  say("cookie", h["set-cookie"] === undefined, `sets a cookie: ${h["set-cookie"]}`);
  // Files a page loads: whether they may be found is asked by cloudflare-proof.mjs.
  if (row.group !== "part") for (const p of judgeSearch(profile, { status, headers: h, body: row.method === "HEAD" ? "" : answer.robots }, { closed: row.closed })) say("search", false, p);
  if (row.group === "part") say("empty", answer.size > 0, "nothing in it");
  if (row.url === "/robots.txt" && row.method !== "HEAD") say("robots", /^User-agent: \*/im.test(answer.robots) && (profile !== "production" || !/^Disallow:\s*\/\s*$/im.test(answer.robots)), "names no rule for search engines, or closes the site");
  if (row.picture) say("picture", h["content-type"] === "image/png" && answer.png && answer.size > 5000 && (row.picture === true || String(answer.png) === String(row.picture)), `${h["content-type"]}, ${answer.png ?? "no picture"}, ${answer.size} bytes`);
  say("token", !answer.token, "the token is in the answer");

  if (row.lang) {
    if (!page) return [...out, ["html", `no page: ${h["content-type"]}`]];
    say("lang", page.lang === row.lang, `lang "${page.lang}"`);
    say("dir", page.dir === row.dir, `dir "${page.dir}"`);
    say("html", !page.errorShell, "the error page of the framework");
    const strange = page.parts.filter((u) => new URL(u, SITE).origin !== SITE && !u.startsWith("data:"));
    say("foreign", !strange.length, `loads ${strange[0]}`);
  }
  if (row.demos?.length && page) {
    say("demo", row.demos.every((d) => page.demos.includes(d)) && (row.demos.length > 1 ? LAB_DEMOS.every((d) => page.demoLinks.includes(`${localePath(row.lang, `/projects/${d.slug}`)}#dene`)) : page.demoPlace), `shows ${page.demos.join(", ") || "no demo"}, or no way to it without script`);
    say("referrer", /^(strict-origin|strict-origin-when-cross-origin|same-origin|no-referrer)$/.test(h["referrer-policy"] ?? ""), `Referrer-Policy "${h["referrer-policy"]}"`);
  }
  if (row.page && page) out.push(...judgePage(row, page, rows));
  if (row.secretPage && page) {
    const csp = h["content-security-policy"] ?? "";
    say("title", page.title === row.secretPage.title, `"${page.title}"`);
    say("heading", page.headings.join() === row.secretPage.heading, `"${page.headings.join()}"`);
    say("no-script", page.noScript.includes(row.secretPage.noScript), "nothing is said to a visitor without script");
    say("referrer", h["referrer-policy"] === "no-referrer", `Referrer-Policy "${h["referrer-policy"]}"`);
    const rule = Object.fromEntries(csp.split(";").map((d) => d.trim().split(/ (.*)/s)));
    const key = `'nonce-${page.nonces[0]}'`;
    // YL-092: a ready file has no random key; its policy names the fingerprint of every script and style, and nothing else.
    const allowed = page.nonces.some(Boolean) ? new Set(page.nonces).size === 1 && rule["script-src"] === key && rule["style-src"] === key : rule["script-src"] === page.prints.script && rule["style-src"] === page.prints.style;
    say("nonce", page.nonces.length > 1 && allowed && rule["default-src"] === "'none'", "a script or style without the key or fingerprint of the policy, or a wider policy");
    say("action", page.readsToken && row.secretPage.buttons.every((b) => page.buttons.includes(b)) && rule["connect-src"] === row.secretPage.connect, `${page.readsToken ? "" : "no script that reads the token; "}buttons ${page.buttons.join(", ") || "none"}; may ask ${rule["connect-src"]}`);
    say("foreign", page.foreign === 0, `${page.foreign} parts are loaded from an address`);
  }
  if (row.sameAs) {
    const first = rows.find((r) => r.id === row.sameAs)?.answer;
    say("same", first && first.status === status && first.same === answer.same, `another page than "${row.sameAs}"`);
    if (row.secretPage) say("nonce", page && (!page.nonces.some(Boolean) || first?.page?.nonces[0] !== page.nonces[0]), "the same key twice: a stored answer");
  }
  if (row.day && status === 200) {
    try {
      out.push(...judgeDay(row.day, answer.text, now));
      if (commit && row.day === "/version.json") say("commit", JSON.parse(answer.text).sha === commit, `the site was built from ${JSON.parse(answer.text).sha ?? "an unnamed commit"}, the list is from ${commit}: green or red, the rows do not speak about this commit`);
    } catch (e) { say("type", false, `not readable: ${e.message}`); }
  }
  return out;
}

// ---- asking

/** The address to ask. Anything but this computer needs --remote, https, and a bare host. */
export function readTarget(argv) {
  const value = (name) => { const i = argv.indexOf(name); return i < 0 ? undefined : argv[i + 1] ?? ""; };
  const [remote, report] = [value("--remote"), value("--report")];
  const free = argv.filter((a, i) => !a.startsWith("--") && !["--remote", "--report"].includes(argv[i - 1]));
  const unknown = argv.filter((a) => a.startsWith("--") && !["--remote", "--report", "--production"].includes(a));
  if (unknown.length || free.length + (remote === undefined ? 0 : 1) !== 1 || report === "" || report?.startsWith("--")) throw new Error("one address, please: local, http://localhost:<port>, or --remote https://<host>");
  const options = { report, profile: argv.includes("--production") ? "production" : "preview" };
  if (free[0] === "local") return { ...options, local: true, base: `http://localhost:${PORT}` };
  const text = remote ?? free[0];
  const url = URL.canParse(text) ? new URL(text) : undefined;
  if (!url || url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw new Error("the address must be a bare host");
  const here = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (remote === undefined ? !here || url.protocol !== "http:" : url.protocol !== "https:") throw new Error(`${url.host} is refused: another computer needs --remote and https`);
  return { ...options, base: url.origin };
}

/** One request. Refuses other methods, other hosts and every header that could carry a secret. */
export function ask(base, url, { method = "GET", headers = {} } = {}) {
  const target = new URL(url, base);
  if (target.origin !== base || url.startsWith("//")) throw new Error(`another host: ${url}`);
  if (!["GET", "HEAD"].includes(method)) throw new Error(`method ${method}`);
  for (const [k, v] of Object.entries(headers)) if (!["accept-language", "user-agent"].includes(k) && !(k === "cookie" && /^NEXT_LOCALE=[\w-]+$/.test(v))) throw new Error(`header ${k}`);
  return new Promise((resolve, reject) => {
    // node's own client: fetch() would add an Accept-Language of its own.
    const request = (target.protocol === "https:" ? https : http).request(target, { method, headers: { "accept-language": "tr", ...headers }, agent: false, timeout: 60_000 }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c)).on("error", reject).on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    request.on("timeout", () => request.destroy(new Error("no answer in 60 s"))).on("error", reject).end();
  });
}

const PART_TYPES = { js: /javascript/, css: /^text\/css/, woff2: /^font\/woff2/, webmanifest: /manifest\+json/ };
/** One row for every file of ours that a page names: a page whose script or style is missing is a dead page. */
function partRows(rows) {
  const urls = new Set(rows.flatMap((r) => (r.lang && r.answer?.page?.parts) || []).map((u) => new URL(u, SITE)).filter((u) => u.origin === SITE).map((u) => `${u.pathname}${u.search}`));
  return [...urls].sort().map((url) => ({ id: `part ${url}`, group: "part", url, status: [200], script: "-", type: PART_TYPES[/\.(\w+)$/.exec(url)?.[1]] ?? /^image\// }));
}

/** Asks every row (four at a time), then the files the pages name, and judges when all answers are there. */
export async function run(base, { rows, now, profile, commit, get = ask }) {
  const worker = async (waiting) => {
    for (let row = waiting.shift(); row; row = waiting.shift()) {
      try {
        const raw = await get(base, row.url, row);
        row.answer = readAnswer(raw);
        if (raw.headers.location) {
          const to = new URL(raw.headers.location, base);
          row.answer.target = to.origin === base ? `${to.pathname}${to.search}` : to.href;
          if (row.final && to.origin === base) row.answer.final = (await get(base, row.answer.target, row)).status;
        }
      } catch (e) { row.answer = undefined; row.failure = e.message; }
    }
  };
  const askAll = (list) => { const waiting = [...list]; return Promise.all([1, 2, 3, 4].map(() => worker(waiting))); };
  await askAll(rows);
  const parts = partRows(rows);
  await askAll(parts);
  const all = [...rows, ...parts];
  for (const row of all) row.problems = judge(row, { rows, now, profile, commit });
  return all;
}

async function main(argv) {
  const { base, local, profile, report } = readTarget(argv);
  // The expected texts are those of this checkout, so the site must be built from it.
  const commit = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).stdout?.trim();
  if (!commit) throw new Error("no git checkout: the commit cannot be compared");
  const matrix = await buildMatrix();
  const now = new Date();
  const options = { rows: matrix, now, profile, commit };
  let rows;
  let log;
  if (local) {
    if (await askLocal("/version.json").then(() => true, () => false)) throw new Error(`port ${PORT} is in use: stop the other local check first`);
    const work = path.join(root, ".wrangler/boundary");
    const clear = () => rmSync(work, { recursive: true, force: true });
    clear();
    process.once("exit", clear); // also after Ctrl-C, which ends the process before "finally"
    process.once("SIGHUP", () => process.kill(process.pid, "SIGTERM"));
    try {
      copyBuild(work, { profile });
      log = await serve(work, async () => { rows = await run(base, options); });
    } finally { clear(); }
  } else rows = await run(base, options);

  const groups = {};
  for (const row of rows) {
    const g = (groups[row.group] ??= { rows: 0, red: 0 });
    g.rows += 1;
    g.red += row.problems.length ? 1 : 0;
    console.log(`${row.problems.length ? "RED  " : "green"}  ${row.id}`);
    for (const [rule, text] of row.problems) console.log(`         x ${rule}: ${text}`);
  }
  const leaked = log?.includes(TOKEN) ?? false;
  if (leaked) console.log("RED    the token is in the log of the local Worker");
  const red = rows.filter((r) => r.problems.length).length + (leaked ? 1 : 0);
  console.log(Object.entries(groups).map(([g, n]) => `  ${g}: ${n.rows} rows, ${n.red} red`).join("\n"));
  console.log(`  shared links: ${rows.filter((r) => r.share?.own).length} pages with a card of their own, ${rows.filter((r) => r.share && !r.share.own).length} with the general card of their language (the home page)`);
  console.log(`cloudflare-boundary ${profile} ${base}: ${rows.length} rows, ${red} red`);
  if (report) {
    mkdirSync(path.dirname(path.resolve(report)), { recursive: true });
    const plain = rows.map(({ answer: a, ...row }) => ({ ...row, cache: row.cache && String(row.cache), type: row.type && String(row.type), got: a && { status: a.status, target: a.target, final: a.final, headers: a.headers, size: a.size, page: a.page && { ...a.page, sentences: a.page.sentences.length, parts: a.page.parts.length } } }));
    writeFileSync(report, `${JSON.stringify({ base, profile, commit, at: now.toISOString(), day: siteDate(now), rows: plain.length, red, groups, matrix: plain }, null, 1)}\n`);
  }
  return red ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (e) => { console.error(`stopped: ${e.message}`); process.exit(2); });
}
