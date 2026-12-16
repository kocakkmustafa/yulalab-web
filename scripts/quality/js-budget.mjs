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
 * etiketlerinden okunur (noModule hariç), gzip seviye 9. Eski manifest ölçümünün karşılığıdır
 * (main 9956b35b, aynı HTML yöntemi: / 167723 B, /projects 179633 B).
 *   /            Next 16.5.2: 197499 B, 10 JS dosyası   (Next 15 tabanı 173519 B)
 *   /projects    Next 16.5.2: 207205 B, 10 JS dosyası   (Next 15 tabanı 171314 B)
 *   static/chunks/**\/*.js toplamı: 695758 B (Next 15 tabanı, DEĞİŞMEDİ; Next 16: 338426 B, 34 dosya)
 * Bütçe = ölçüm x 1.15 (güvenlik payı), 1000 B'a yukarı yuvarlanır. Next 16 çerçeve istemcisi
 * ilk yükü webpack'te de Turbopack'te de büyüttü (webpack 198237 / 209403 B); / ve /projects
 * tabanı bu yüzden Next 16 ölçümüne taşındı.
 * Amaç: mevcut main'i kırmızıya çekmeden yalnız büyük regresyonu yakalamak.
 *
 * Kullanım: node scripts/quality/js-budget.mjs [--root .next]
 *   test/negatif deneme için: --max-home N --max-projects N --max-total N (bayt)
 * Başarısızlıkta exit 1 ve aşılan rota yazılır.
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";

const MARGIN = 1.15;
const roundUp = (n) => Math.ceil(n / 1000) * 1000;
const BASELINE = { home: 197499, projects: 207205, total: 695758 };
const DEFAULTS = {
  home: roundUp(BASELINE.home * MARGIN),
  projects: roundUp(BASELINE.projects * MARGIN),
  total: roundUp(BASELINE.total * MARGIN),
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
}
const chunksDir = path.join(root, "static", "chunks");
if (!existsSync(chunksDir) || !statSync(chunksDir).isDirectory()) fail(`static/chunks yok: ${chunksDir}`);
const all = walk(chunksDir);
checks.push({ label: `static/chunks toplamı (gzip, ${all.length} dosya)`, bytes: all.reduce((s, f) => s + gz(f), 0), max: limit("total") });

let failed = false;
for (const c of checks) {
  const over = c.bytes > c.max;
  failed ||= over;
  console.log(`${over ? "AŞILDI" : "ok    "} ${c.label}: ${c.bytes} / ${c.max} B`);
}
if (failed) fail("JS bayt bütçesi aşıldı");
console.log("js-budget: geçti (CWV bu adımda ölçülmez)");
