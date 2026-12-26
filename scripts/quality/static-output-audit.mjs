#!/usr/bin/env node
/**
 * Statik cikti denetcisi (WEB-180-A), RAPOR kipi.
 *
 * Bir `.next` klasorunu (bayrak kapali uretim derlemesi) okur ve basar:
 *   1. prerender-manifest'te `initialRevalidateSeconds` sayi olan rotalar (ISR);
 *   2. yayimlanan kayittaki (public/portfolio-registry.json) suereli iddia
 *      cumleleri, kapsamlari ve rakam sozcukleri; 14 dilde, onceden uretilmis
 *      .html/.rsc/.body/.meta ve static/** icinde aranir. Kaydin kendisi haric;
 *   3. `/_next/image` gecen onceden uretilmis sayfalar ve `node:fs` kullanan
 *      sunucu rotalari;
 *   4. boyutlar: istemci JS gzip toplami, dil basina HTML+RSC, .next/server toplami;
 *   5. (WEB-180-E) gorsel calisma zamani: images.loader ve uygulama kodunda `sharp`.
 *
 * Varsayilan kip RAPORdur: hicbir bulgu cikis kodunu degistirmez (0).
 * `--strict`: (1) ISR rota sayisi ya da (2) iddia cumlesi/kapsami isabeti sifir
 * degilse cikis kodu 1; (5) required-server-files.json varsa (W8 bayragi kapaliyken) loader "custom" degilse ya da
 * uygulama dosyasi `sharp` yukluyorsa da 1. Rakam sozcugu isabetleri (figureWords) yalniz bilgi
 * amaclidir (kisa, yaygin sozcukler; yanlis pozitif riski) ve strict'i etkilemez.
 * Bu surumde hicbir yerde (ci.yml, build zinciri) --strict cagrilmaz.
 *
 * Kullanim: node scripts/quality/static-output-audit.mjs [--root .next]
 *   [--registry public/portfolio-registry.json] [--messages messages]
 *   [--json | --summary] [--strict] [--max-hits N]
 * Yalniz verilen klasoru, kayit dosyasini ve messages/content-*.json okur.
 * Ag yok, .env yok, yazma yok.
 *
 * (3) node:fs secimi: yalniz UYGULAMA kodu sayilir. Rota girdisi
 * (`.next/server/app/**\/{page,route}.js`) ve onun webpack'le yukledigi
 * `server/chunks/<id>.js` parcalari taranir; `node_modules/next/dist` altindaki
 * Next ic kodu `.next` disinda kaldigi icin zaten girmez. Parca-rota eslemesi
 * sezgiseldir (`.X(0,[ids]` ifadesi); eslesmeyen, ama node:fs iceren parcalar
 * `unattributedFsChunks` altinda ayrica listelenir.
 */
import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, "../..");
const LOCALES = [
  "tr", "en", "es-419", "pt-BR", "de", "fr", "ja", "ar",
  "it", "ko", "id", "pl", "hi", "zh-Hans",
];
const PRERENDER_EXT = new Set([".html", ".rsc", ".body", ".meta"]);
const STATIC_TEXT_EXT = new Set([".js", ".css", ".json", ".txt", ".html", ".rsc", ".svg"]);
const REGISTRY_BASENAME = "portfolio-registry.json";

function arg(name, argv) {
  const i = argv.indexOf(`--${name}`);
  return i > -1 ? argv[i + 1] : undefined;
}

function walk(dir) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) out.push(...walk(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

const posix = (p) => p.split(path.sep).join("/");
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

/* ---------- (1) ISR ---------- */
export function auditRevalidate(root) {
  const file = path.join(root, "prerender-manifest.json");
  if (!existsSync(file)) return { found: false, routes: [], sourceRoutes: [], count: 0, prerenderedPaths: 0 };
  const manifest = readJson(file);
  const routes = Object.entries(manifest.routes ?? {})
    .filter(([, v]) => typeof v?.initialRevalidateSeconds === "number")
    .map(([route, v]) => ({
      route,
      srcRoute: v.srcRoute ?? route,
      initialRevalidateSeconds: v.initialRevalidateSeconds,
    }))
    .sort((a, b) => a.route.localeCompare(b.route));
  const bySrc = new Map();
  for (const r of routes) {
    const cur = bySrc.get(r.srcRoute) ?? { srcRoute: r.srcRoute, initialRevalidateSeconds: r.initialRevalidateSeconds, prerenderedPaths: 0 };
    cur.prerenderedPaths += 1;
    bySrc.set(r.srcRoute, cur);
  }
  return {
    found: true,
    // Basliktaki sayi: ISR kaynak rotasi (srcRoute) sayisi.
    count: bySrc.size,
    prerenderedPaths: routes.length,
    sourceRoutes: [...bySrc.values()].sort((a, b) => a.srcRoute.localeCompare(b.srcRoute)),
    routes,
  };
}

/* ---------- (2) iddia aramasi ---------- */
const htmlEscape = (s) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#x27;");
const jsonEscape = (s) => JSON.stringify(s).slice(1, -1);

// An Arabic page writes a date between two invisible signs (`keepDates` in src/lib/locale-format.ts).
const datesKept = (s) => s.replace(/\b\d{4}-\d{2}-\d{2}\b/g, "\u2066$&\u2069");

function variants(text) {
  return [...new Set([text, datesKept(text)].flatMap((s) => [s, htmlEscape(s), jsonEscape(s)]))];
}

/** Kayittaki + 12 dilin content-*.json karsiliklarindan ara-igne listesi. */
export function buildNeedles(registry, messagesDir) {
  const content = {};
  for (const locale of LOCALES) {
    if (locale === "tr" || locale === "en") continue;
    const file = path.join(messagesDir, `content-${locale}.json`);
    content[locale] = existsSync(file) ? readJson(file) : {};
  }
  const needles = [];
  const add = (claimId, kind, lang, text) => {
    if (typeof text !== "string" || text.trim().length < 3) return;
    needles.push({ claimId, kind, lang, text, variants: variants(text) });
  };
  for (const product of registry.products ?? []) {
    for (const claim of product.claims ?? []) {
      // Kaldirilmis (withheld) iddianin metni bos gelir; bos olanlar atlanir.
      add(claim.id, "statement", "tr", claim.statementTr);
      add(claim.id, "statement", "en", claim.statementEn);
      add(claim.id, "scope", "tr", claim.scopeTr);
      add(claim.id, "scope", "en", claim.scopeEn);
      for (const locale of Object.keys(content)) {
        if (claim.statementEn) add(claim.id, "statement", locale, content[locale][claim.statementEn]);
        if (claim.scopeEn) add(claim.id, "scope", locale, content[locale][claim.scopeEn]);
      }
      for (const words of Object.values(claim.figureWords ?? {})) {
        for (const [lang, w] of Object.entries(words ?? {})) add(claim.id, "figureWord", lang, w);
      }
    }
  }
  // Ayni (iddia, tur, metin) ucluyu tekille; dilleri birlestir.
  const merged = new Map();
  for (const n of needles) {
    const key = `${n.claimId}\u0000${n.kind}\u0000${n.text}`;
    const cur = merged.get(key);
    if (cur) cur.langs.push(n.lang);
    else merged.set(key, { ...n, langs: [n.lang] });
  }
  return [...merged.values()];
}

const WORD_CHAR = /[\p{L}\p{N}]/u;
function containsWord(haystack, word) {
  let from = 0;
  for (;;) {
    const i = haystack.indexOf(word, from);
    if (i === -1) return false;
    const before = i === 0 ? "" : haystack[i - 1];
    const after = haystack[i + word.length] ?? "";
    if (!(before && WORD_CHAR.test(before)) && !(after && WORD_CHAR.test(after))) return true;
    from = i + 1;
  }
}

function searchableFiles(root) {
  const files = [];
  for (const sub of ["server/app", "server/pages"]) {
    for (const f of walk(path.join(root, sub))) {
      if (PRERENDER_EXT.has(path.extname(f))) files.push(f);
    }
  }
  for (const f of walk(path.join(root, "static"))) {
    if (STATIC_TEXT_EXT.has(path.extname(f))) files.push(f);
  }
  return files.filter((f) => path.basename(f) !== REGISTRY_BASENAME);
}

export function auditClaims(root, needles, maxHits = 500) {
  const files = searchableFiles(root);
  const hits = [];
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    for (const n of needles) {
      const found =
        n.kind === "figureWord"
          ? containsWord(text, n.text) || containsWord(text, htmlEscape(n.text))
          : n.variants.some((v) => text.includes(v));
      if (found) {
        hits.push({
          file: posix(path.relative(root, file)),
          claimId: n.claimId,
          kind: n.kind,
          langs: n.langs,
        });
      }
    }
  }
  const strictHits = hits.filter((h) => h.kind !== "figureWord");
  const count = (kind) => hits.filter((h) => h.kind === kind).length;
  return {
    filesSearched: files.length,
    needles: needles.length,
    totalHits: hits.length,
    statementHits: count("statement"),
    scopeHits: count("scope"),
    figureWordHits: count("figureWord"),
    // strict'in baktigi sayi: cumle + kapsam isabeti.
    claimHits: strictHits.length,
    claimIdsHit: [...new Set(strictHits.map((h) => h.claimId))].sort(),
    filesWithClaimHits: [...new Set(strictHits.map((h) => h.file))].length,
    hitsTruncated: hits.length > maxHits,
    hits: hits.slice(0, maxHits),
  };
}

/* ---------- (3) /_next/image ve node:fs ---------- */
const FS_RE = /["']node:fs(?:\/promises)?["']|require\(["']fs(?:\/promises)?["']\)/;

function routeFromServerFile(root, file) {
  let rel = posix(path.relative(path.join(root, "server/app"), file));
  rel = rel.replace(/\.(html|rsc|body|meta)$/, "").replace(/\.segment$/, "");
  return "/" + rel.replace(/(^|\/)index$/, "");
}

export function auditImageAndFs(root) {
  const imagePages = new Set();
  for (const f of walk(path.join(root, "server/app"))) {
    const ext = path.extname(f);
    if (ext !== ".html" && ext !== ".rsc") continue;
    if (readFileSync(f, "utf8").includes("/_next/image")) imagePages.add(routeFromServerFile(root, f));
  }

  const chunksDir = path.join(root, "server/chunks");
  const fsChunkIds = new Map(); // chunk dosya adi -> true
  for (const f of walk(chunksDir)) {
    if (path.extname(f) === ".js" && FS_RE.test(readFileSync(f, "utf8"))) fsChunkIds.set(path.basename(f), true);
  }
  const attributed = new Set();
  const fsRoutes = [];
  for (const f of walk(path.join(root, "server/app"))) {
    const base = path.basename(f);
    if (base !== "page.js" && base !== "route.js") continue;
    const src = readFileSync(f, "utf8");
    const reasons = [];
    if (FS_RE.test(src)) reasons.push("entry");
    const chunks = new Set();
    for (const m of src.matchAll(/\.X\(0,\s*\[([^\]]*)\]/g)) {
      for (const id of m[1].split(",").map((s) => s.trim().replace(/^["']|["']$/g, "")).filter(Boolean)) chunks.add(`${id}.js`);
    }
    for (const m of src.matchAll(/require\(["'][./]*(?:chunks\/)?([^"']+\.js)["']\)/g)) chunks.add(path.basename(m[1]));
    for (const c of chunks) {
      if (fsChunkIds.has(c)) {
        reasons.push(`chunk:${c}`);
        attributed.add(c);
      }
    }
    if (reasons.length) {
      const route = "/" + posix(path.relative(path.join(root, "server/app"), path.dirname(f))).replace(/^\.$/, "");
      fsRoutes.push({ route, entry: posix(path.relative(root, f)), via: reasons });
    }
  }
  return {
    imagePages: [...imagePages].sort(),
    imagePageCount: imagePages.size,
    fsRoutes: fsRoutes.sort((a, b) => a.route.localeCompare(b.route)),
    fsRouteCount: fsRoutes.length,
    unattributedFsChunks: [...fsChunkIds.keys()].filter((c) => !attributed.has(c)).sort(),
    scope: "uygulama rotalari ve yukledikleri server/chunks parcalari; Next ic kodu (node_modules/next/dist) .next disinda oldugu icin haric",
  };
}

/* ---------- (5) gorsel calisma zamani (WEB-180-E) ---------- */
const SHARP_RE = /require\(["'](?:sharp|@img\/sharp[^"']*)["']\)|from\s*["'](?:sharp|@img\/sharp[^"']*)["']|import\(["']sharp["']\)/;

/**
 * `images.loader` "custom" ise sayfalar /_img altindaki derleme-zamani dosyalara baglanir; calisma zamaninda
 * gorsel boyutlandirma yoktur. Uygulama dosyalari (server/app, server/chunks, middleware) `sharp` yuklemez.
 * Next'in kendi sunucu izi (next-server.js.nft.json) `sharp`i istege bagli bagimlilik olarak listeleyebilir;
 * bu yalniz bilgi icin `nextTraceMentionsSharp` altinda raporlanir, uygulama kodu sayilmaz.
 */
export function auditImageRuntime(root) {
  const file = path.join(root, "required-server-files.json");
  const found = existsSync(file);
  const cfg = found ? (readJson(file).config ?? {}) : {};
  const loader = found ? (cfg.images?.loader ?? null) : null;
  // Bayrakli (W8) derlemede loader bilerek "default": 3D deneyim /_next/image adreslerini sabit yazar.
  const w8Flag = found && cfg.env?.NEXT_PUBLIC_W8_EXPERIENCE === "1";
  const appSharpFiles = [];
  for (const sub of ["server/app", "server/chunks", "server/pages"]) {
    for (const f of walk(path.join(root, sub))) {
      if (path.extname(f) === ".js" && SHARP_RE.test(readFileSync(f, "utf8"))) appSharpFiles.push(posix(path.relative(root, f)));
    }
  }
  for (const f of ["server/middleware.js", "server/edge-runtime-webpack.js"]) {
    const full = path.join(root, f);
    if (existsSync(full) && SHARP_RE.test(readFileSync(full, "utf8"))) appSharpFiles.push(f);
  }
  const trace = path.join(root, "next-server.js.nft.json");
  const nextTraceMentionsSharp = existsSync(trace) && readFileSync(trace, "utf8").includes("sharp");
  appSharpFiles.sort();
  return {
    found,
    loader,
    w8Flag,
    appSharpFiles,
    nextTraceMentionsSharp,
    // "yok": ayar bulundu, yukleyici custom ve uygulama kodu sharp yuklemiyor.
    runtimeSharp: !(found && loader === "custom" && appSharpFiles.length === 0),
  };
}

/* ---------- (4) boyutlar ---------- */
function dirSize(dir) {
  let total = 0;
  for (const f of walk(dir)) total += lstatSize(f);
  return total;
}
const lstatSize = (f) => lstatSync(f).size;

export function auditSizes(root) {
  let jsRaw = 0;
  let jsGzip = 0;
  let jsFiles = 0;
  for (const f of walk(path.join(root, "static"))) {
    if (path.extname(f) !== ".js") continue;
    const buf = readFileSync(f);
    jsRaw += buf.length;
    jsGzip += gzipSync(buf, { level: 9 }).length;
    jsFiles += 1;
  }
  const perLocale = {};
  const bucket = (name) => (perLocale[name] ??= { htmlBytes: 0, rscBytes: 0, htmlRscBytes: 0, htmlRscGzipBytes: 0, files: 0 });
  const appDir = path.join(root, "server/app");
  for (const f of walk(appDir)) {
    const ext = path.extname(f);
    if (ext !== ".html" && ext !== ".rsc") continue;
    const rel = posix(path.relative(appDir, f));
    const first = rel.split("/")[0].replace(/\.(html|rsc)$/, "");
    const b = bucket(LOCALES.includes(first) ? first : "(dilsiz)");
    const buf = readFileSync(f);
    if (ext === ".html") b.htmlBytes += buf.length;
    else b.rscBytes += buf.length;
    b.htmlRscBytes += buf.length;
    b.htmlRscGzipBytes += gzipSync(buf, { level: 9 }).length;
    b.files += 1;
  }
  return {
    clientJs: { files: jsFiles, rawBytes: jsRaw, gzipBytes: jsGzip },
    perLocaleHtmlRsc: Object.fromEntries(Object.entries(perLocale).sort(([a], [b]) => a.localeCompare(b))),
    serverDirBytes: dirSize(path.join(root, "server")),
  };
}

/* ---------- ana akis ---------- */
export function audit({ root, registryPath, messagesDir, maxHits }) {
  const registry = existsSync(registryPath) ? readJson(registryPath) : { products: [] };
  const needles = buildNeedles(registry, messagesDir);
  return {
    root: posix(root),
    registryAsOf: registry.asOf ?? null,
    revalidate: auditRevalidate(root),
    claims: auditClaims(root, needles, maxHits),
    imageAndFs: auditImageAndFs(root),
    sizes: auditSizes(root),
    imageRuntime: auditImageRuntime(root),
  };
}

export function summarize(r, strict) {
  const kb = (n) => `${(n / 1024).toFixed(1)} KiB`;
  const lines = [];
  lines.push(`Statik cikti denetimi (${strict ? "STRICT" : "rapor"} kipi) · kok: ${r.root}`);
  lines.push(`1. ISR: ${r.revalidate.count} kaynak rota, ${r.revalidate.prerenderedPaths} onceden uretilmis yol (initialRevalidateSeconds sayi)${r.revalidate.found ? "" : " [prerender-manifest YOK]"}`);
  for (const s of r.revalidate.sourceRoutes) lines.push(`   - ${s.srcRoute} · ${s.initialRevalidateSeconds} sn · ${s.prerenderedPaths} yol`);
  lines.push(`2. Iddia: ${r.claims.claimHits} cumle/kapsam isabeti (${r.claims.statementHits} cumle, ${r.claims.scopeHits} kapsam; ${r.claims.filesWithClaimHits} dosya; iddia: ${r.claims.claimIdsHit.join(", ") || "-"}) · ${r.claims.figureWordHits} rakam sozcugu isabeti (bilgi) · ${r.claims.filesSearched} dosya, ${r.claims.needles} ara-metin`);
  for (const h of r.claims.hits.filter((x) => x.kind !== "figureWord").slice(0, 25)) lines.push(`   - ${h.file} · ${h.claimId} · ${h.kind} · ${h.langs.join("/")}`);
  lines.push(`3. /_next/image gecen sayfa: ${r.imageAndFs.imagePageCount} · node:fs kullanan uygulama rotasi: ${r.imageAndFs.fsRouteCount}`);
  for (const x of r.imageAndFs.fsRoutes) lines.push(`   - ${x.route} (${x.via.join(", ")})`);
  if (r.imageAndFs.unattributedFsChunks.length) lines.push(`   (rotaya baglanamayan node:fs parcasi: ${r.imageAndFs.unattributedFsChunks.length})`);
  const s = r.sizes;
  lines.push(`4. Boyut: istemci JS gzip ${kb(s.clientJs.gzipBytes)} (${s.clientJs.files} dosya) · .next/server ${kb(s.serverDirBytes)}`);
  for (const [loc, b] of Object.entries(s.perLocaleHtmlRsc)) lines.push(`   - ${loc}: HTML ${kb(b.htmlBytes)} + RSC ${kb(b.rscBytes)} (gzip ${kb(b.htmlRscGzipBytes)}, ${b.files} dosya)`);
  const ir = r.imageRuntime;
  lines.push(`5. Gorsel: yukleyici ${ir.found ? ir.loader : "?"} · calisma zamaninda sharp: ${ir.found ? (ir.runtimeSharp ? "VAR" : "yok") : "olculmedi"} (uygulama dosyasi: ${ir.appSharpFiles.length}; Next iz dosyasi sharp anar: ${ir.nextTraceMentionsSharp ? "evet" : "hayir"})`);
  return lines.join("\n");
}

export function strictFailures(r) {
  const fails = [];
  if (r.revalidate.count > 0) fails.push(`ISR rota sayisi ${r.revalidate.count} (0 olmali)`);
  if (r.claims.claimHits > 0) fails.push(`iddia cumle/kapsam isabeti ${r.claims.claimHits} (0 olmali)`);
  const ir = r.imageRuntime;
  if (ir.found && !ir.w8Flag && ir.loader !== "custom") fails.push(`gorsel yukleyici ${ir.loader} (custom olmali)`);
  if (ir.appSharpFiles.length > 0) fails.push(`uygulama dosyasi sharp yukluyor: ${ir.appSharpFiles.join(", ")}`);
  return fails;
}

function main(argv) {
  const root = path.resolve(arg("root", argv) ?? ".next");
  if (!existsSync(root)) {
    console.error(`static-output-audit: ${root} yok`);
    return 2;
  }
  const report = audit({
    root,
    registryPath: path.resolve(arg("registry", argv) ?? path.join(REPO_ROOT, "public", REGISTRY_BASENAME)),
    messagesDir: path.resolve(arg("messages", argv) ?? path.join(REPO_ROOT, "messages")),
    maxHits: Number(arg("max-hits", argv) ?? 500),
  });
  const strict = argv.includes("--strict");
  const fails = strict ? strictFailures(report) : [];
  const out = { mode: strict ? "strict" : "report", ...report, strictFailures: fails };
  if (!argv.includes("--json")) console.log(summarize(report, strict));
  if (!argv.includes("--summary")) {
    if (!argv.includes("--json")) console.log("--- JSON ---");
    console.log(JSON.stringify(out, null, 2));
  }
  if (fails.length) {
    console.error(`static-output-audit --strict: ${fails.join("; ")}`);
    return 1;
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
