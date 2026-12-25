#!/usr/bin/env node
/**
 * Post-build JS byte budget (WEB-P0-08).
 *
 * Kapsam: CI'da koşan YALNIZ JS bayt bütçesidir. CWV (LCP/TBT/CLS) Lighthouse
 * sakin makinede ölçülür (WEB-P0-03a5 BLOCKED_TEST); gürültü yüzünden CI'da
 * koşmaz ve burada uydurma bir CWV eşiği yoktur.
 *
 * Ölçüm kaynağı (Next 16, WEB-123): app-build-manifest.json Next 16'da yok. İlk yük artık
 * önceden üretilmiş HTML'in (server/app/en.html, server/app/en/projects.html) `<script src>`
 * etiketlerinden okunur (noModule hariç), gzip seviye 9. Limitler DEĞİŞMEDİ (Next 15 manifest
 * tabanından, main 069477c): / 173519 B, /projects 171314 B, static/chunks toplamı 695758 B.
 * Aynı HTML yöntemiyle ölçüm (2026-12-18, main 6436195d): Next 15 / 144734 B, /projects 156634 B;
 * Next 16.5.2 / 175513 B, /projects 185210 B (Next 16 çerçeve istemcisi ~+30 KB getirir; main'in
 * sonradan küçülmesi payı karşıladı, limitler gevşetilmedi).
 * YL-041 (2026-12-23): the two first-load limits were lowered from 200000 and 198000. Their 15 % margin was measured on
 * Next 15 and left room for about 24 KB of new code unseen. Finished build add1b7db: / 175523 B, /projects 185238 B;
 * the limits were these plus about 5 %. Later that day both came down by 12000, because the message parser left the
 * browser files (src/i18n/format-message.browser.ts): a build in which it is back is over the limit of the home page.
 * YL-041, second step the same day: framer-motion left the pages (some 6 KB of the first load, 19 KB after it), so both
 * come down by 5000 again, the lab page gets a limit of its own, and the number of files is limited too: on a slow phone
 * line every file costs about as much as 10 KB (next.config.mjs, turbopackChunking). Before, it was 10 to 12 files.
 * The total of all files was 342165 B in a finished build of c1d12f4a while its limit stood at 801000 B (base x 1.15 of
 * Next 15): it guarded nothing. Now 600000 B, with room for the code that merged files repeat.
 * They are only ever lowered: what does not fit loads after the first view
 * (src/lib/after-first-view.ts) or makes room elsewhere. The home page with the 3D opening on has its own limit in
 * e2e/experience-first-view.spec.ts, because this script runs on the build with the opening off.
 * YL-041: the HTML of the home page has a limit too, in every language (home-html.mjs says which compression counts).
 * YL-088: the built stylesheets are read too: nothing may reach the visitors of one engine only (css-engines.mjs).
 *
 * Kullanım: node scripts/quality/js-budget.mjs [--root .next]
 *   test/negatif deneme için: --max-home N --max-projects N --max-lab N --max-total N, --max-html N (bayt), --max-files N (sayfa başına dosya)
 * Başarısızlıkta exit 1 ve aşılan rota yazılır.
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { builtStylesheets, oneEngineOnly } from "./css-engines.mjs";
import { HOME_HTML_LIMIT, homeLanguages, packedSizes } from "./home-html.mjs";

const DEFAULTS = {
  home: 167000,
  projects: 177000,
  lab: 170000,
  files: 9,
  total: 600000,
  html: HOME_HTML_LIMIT,
};

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
}
function limit(name) {
  const v = arg(`max-${name}`);
  if (v === undefined) return DEFAULTS[name];
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) fail(`--max-${name} geçersiz: ${v}`);
  return n;
}
function fail(message) {
  console.error(`js-budget: ${message}`);
  process.exit(1);
}
const gz = (file) => gzipSync(readFileSync(file), { level: 9 }).length;

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : entry.name.endsWith(".js") ? [full] : [];
  });
}

const root = path.resolve(arg("root") ?? ".next");

const checks = [];
for (const [label, htmlFile, name] of [
  ["/", path.join("server", "app", "en.html"), "home"],
  ["/projects", path.join("server", "app", "en", "projects.html"), "projects"],
  ["/lab", path.join("server", "app", "en", "lab.html"), "lab"],
]) {
  const htmlPath = path.join(root, htmlFile);
  if (!existsSync(htmlPath)) fail(`prerender HTML yok: ${htmlPath} (önce build gerekir)`);
  const html = readFileSync(htmlPath, "utf8");
  const js = new Set();
  for (const tag of html.match(/<script\b[^>]*>/g) ?? []) {
    if (/noModule|nomodule/i.test(tag)) continue;
    const m = /\ssrc="\/_next\/(static\/[^"?]+\.js)/.exec(tag);
    if (m) js.add(decodeURIComponent(m[1]));
  }
  if (js.size === 0) fail(`HTML'de JS etiketi yok: ${htmlPath}`);
  const bytes = [...js].reduce((sum, f) => sum + gz(path.join(root, f)), 0);
  checks.push({ label: `${label} ilk yük JS (gzip, ${js.size} dosya)`, bytes, max: limit(name) });
  checks.push({ label: `${label} ilk yük dosya sayısı`, bytes: js.size, max: limit("files"), unit: "" });
}
for (const language of homeLanguages()) {
  const file = path.join(root, "server", "app", `${language}.html`);
  if (!existsSync(file)) fail(`prerender HTML yok: ${file}`);
  const { zstd, brotli, gzip } = packedSizes(readFileSync(file));
  checks.push({ label: `ana sayfa HTML ${language} (zstd ${zstd}, brotli ${brotli}; yalnız bilgi: gzip ${gzip})`, bytes: Math.max(zstd, brotli), max: limit("html") });
}
const chunksDir = path.join(root, "static", "chunks");
if (!existsSync(chunksDir) || !statSync(chunksDir).isDirectory()) fail(`static/chunks yok: ${chunksDir}`);
const all = walk(chunksDir);
checks.push({ label: `static/chunks toplamı (gzip, ${all.length} dosya)`, bytes: all.reduce((s, f) => s + gz(f), 0), max: limit("total") });

let failed = false;
for (const c of checks) {
  const over = c.bytes > c.max;
  failed ||= over;
  console.log(`${over ? "AŞILDI" : "ok    "} ${c.label}: ${c.bytes} / ${c.max}${c.unit ?? " B"}`);
}
if (failed) fail("JS bayt bütçesi aşıldı");
const sheets = builtStylesheets(root);
if (sheets.length === 0) fail("no built stylesheet found");
const single = sheets.flatMap(([file, css]) => oneEngineOnly(css).map((found) => `${file} ${found}`));
if (single.length) fail(`CSS that reaches one browser engine only (scripts/quality/css-engines.mjs):\n${single.join("\n")}`);
console.log(`ok     CSS for every engine (${sheets.length} files)`);
console.log("js-budget: geçti (CWV bu adımda ölçülmez)");
