#!/usr/bin/env node
/**
 * Lighthouse / CWV kapısı (QA-WEB-02).
 *
 * Üretim derlemesini (.next, önce `pnpm build`) yerel porta `next start` ile kaldırır,
 * /tr, /en ve /en/lab rotalarını mobil + masaüstü presetiyle ölçer; her kombinasyon için N koşunun
 * MEDYANINI alır ve eşikle karşılaştırır. Lighthouse'u `npx lighthouse@<sürüm>` ile çalıştırır
 * (projeye bağımlılık eklenmez; önceki denetimler de `npx lighthouse` ile yapıldı).
 *
 * Eşikler: performans mobil >= 80, masaüstü >= 80 (mobilden az olamaz); a11y >= 95 (ikisi de).
 * TBT/LCP/CLS yalnız raporlanır, eşik değildir (paylaşılan CI makinesinde TBT kararsız).
 *
 * Kullanım: node scripts/lighthouse.mjs [--runs 3] [--routes /tr,/en,/en/lab] [--presets mobile,desktop]
 *           [--port 4191] [--out lighthouse-results] [--base-url http://host:port]
 * Çıktı: <out>/results.json, <out>/summary.md, <out>/raw/*.json. Kapı kaldıysa exit 1.
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const LIGHTHOUSE_VERSION = "12.8.2";
export const THRESHOLDS = {
  mobile: { performance: 80, accessibility: 95 },
  desktop: { performance: 80, accessibility: 95 },
};

/** Medyan; boş girişte null (uydurma sayı yok). */
export function median(values) {
  const nums = (values ?? []).filter((v) => typeof v === "number" && Number.isFinite(v));
  if (nums.length === 0) return null;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

const validRun = (r) => r && Number.isFinite(r.performance) && Number.isFinite(r.accessibility);

/** Hedef koşu sayısına göre asgari geçerli koşu: 3 -> 2, 1 -> 1. */
export function minRuns(target) {
  return Math.max(1, Math.ceil((target * 2) / 3));
}

/**
 * runs: [{performance, accessibility, tbt?, lcp?, cls?}] (performance/a11y 0-100).
 * Yalnız perf VE a11y sayısal olan koşular sayılır; tüm medyanlar aynı koşu kümesinden alınır.
 * Geçerli koşu asgarinin altındaysa durum "eksik" olur ve geçti sayılmaz.
 */
export function evaluate(preset, runs, thresholds = THRESHOLDS, target = 3) {
  const limit = thresholds[preset];
  if (!limit) throw new Error(`bilinmeyen preset: ${preset}`);
  const list = (runs ?? []).filter(validRun);
  const medians = {
    performance: median(list.map((r) => r.performance)),
    accessibility: median(list.map((r) => r.accessibility)),
    tbt: median(list.map((r) => r.tbt)),
    lcp: median(list.map((r) => r.lcp)),
    cls: median(list.map((r) => r.cls)),
  };
  const failures = [];
  let status = "geçti";
  if (list.length < minRuns(target)) {
    status = "eksik";
    failures.push(`eksik ölçüm: ${list.length}/${target} geçerli koşu (en az ${minRuns(target)})`);
  } else {
    for (const key of ["performance", "accessibility"]) {
      if (medians[key] < limit[key]) failures.push(`${key} ${medians[key]} < ${limit[key]}`);
    }
    if (failures.length) status = "kaldı";
  }
  return { preset, runs: list.length, target, medians, status, pass: failures.length === 0, failures };
}

/** continue-on-error job'unda kırmızı görünmediği için GitHub annotation satırları. */
export function annotations(results) {
  const lines = results.filter((r) => !r.pass).map((r) => `::warning title=Lighthouse ${r.route} ${r.preset}::${r.status}: ${r.failures.join("; ")}`);
  if (results.length === 0) lines.push("::warning title=Lighthouse::ölçüm sonucu yok");
  return lines;
}

/** Sunucu açılmadı / beklenmeyen hata: results.json + summary.md içeriği. */
export function failureReport(reason) {
  const text = String(reason);
  return {
    json: { lighthouse: LIGHTHOUSE_VERSION, thresholds: THRESHOLDS, pass: false, error: text, results: [] },
    markdown: `## Lighthouse özeti\n\nÖlçüm alınamadı: ${text}\n`,
    annotation: `::warning title=Lighthouse::ölçüm alınamadı: ${text.replace(/\r?\n/g, " ")}`,
  };
}

export function toMarkdown(results) {
  const fmt = (v, d = 0) => (v === null || v === undefined ? "-" : Number(v).toFixed(d));
  const lines = [
    "## Lighthouse özeti (koşu medyanı)",
    "",
    "| Rota | Preset | Geçerli koşu | Perf | A11y | TBT ms | LCP ms | CLS | Sonuç |",
    "|---|---|---|---|---|---|---|---|---|",
  ];
  for (const r of results) {
    const m = r.medians;
    lines.push(
      `| ${r.route} | ${r.preset} | ${r.runs}/${r.target ?? r.runs} | ${fmt(m.performance)} | ${fmt(m.accessibility)} | ${fmt(m.tbt)} | ${fmt(m.lcp)} | ${fmt(m.cls, 3)} | ${r.pass ? "GEÇTİ" : r.status.toUpperCase() + ": " + r.failures.join("; ")} |`,
    );
  }
  const retried = results.filter((r) => r.toolRetries > 0);
  if (retried.length) {
    lines.push("", `Araç hatası yeniden denemesi: ${retried.map((r) => `${r.route} ${r.preset} ${r.toolRetries}`).join(", ")} (araç hatası ${RETRYABLE_TOOL_ERRORS.join(", ")}; çıkış 0 olan ölçüm ve siteden kaynaklanabilen hatalar hiç yeniden denenmez)`);
  }
  lines.push("", `Eşik: perf >= ${THRESHOLDS.mobile.performance} (mobil), >= ${THRESHOLDS.desktop.performance} (masaüstü); a11y >= ${THRESHOLDS.mobile.accessibility}. TBT/LCP/CLS yalnız bilgi.`);
  return lines.join("\n") + "\n";
}

export function overallPass(results) {
  return results.length > 0 && results.every((r) => r.pass);
}

/** Araç hatası (NO_NAVSTART) nedeniyle düşen tekil ölçüm için yuva başına en çok bu kadar EK deneme. */
export const MAX_TOOL_RETRIES = 2;

/**
 * Yeniden denenebilir Lighthouse runtimeError kodları (izin listesi). Yalnız "sayfadan değil, izleme
 * kaydından kaynaklanır" diye okunmuş kodlar girer (lighthouse@12.8.2 core/lib/lh-error.js):
 * - NO_NAVSTART: ileti `badTraceRecording` ("Something went wrong with recording the trace over your
 *   page load"); iz kaydı araç/Chrome tarafında bozulur, sayfa içeriğiyle ilgili değildir.
 * Bilerek EKLENMEYENLER (siteden kaynaklanabilir, yeniden denemek denetimi gevşetir): ERRORED_DOCUMENT_REQUEST,
 * FAILED_DOCUMENT_REQUEST, PAGE_HUNG, NO_FCP, NO_LCP ve süre aşımı (status null).
 */
export const RETRYABLE_TOOL_ERRORS = ["NO_NAVSTART"];

/**
 * Tek bir lighthouse çağrısının sonucunu sınıflar (saf). status: çıkış kodu (null = süre aşımı/sinyal);
 * report: ayrıştırılmış rapor JSON'u ya da okunamadıysa null.
 * Çıkış 0 -> her zaman {ok:true} (puan ne olursa olsun; yeniden deneme yok; null rapor extractRun'da fırlatır, WEB-232 öncesi gibi).
 * Sayı olmayan status (null, "SIGTERM" gibi sinyal/hata kodu) -> retry:false. Aksi halde yalnız raporda
 * runtimeError.code izin listesindeyse retry:true; diğer her durumda retry:false (yuva geçersiz, eski davranış).
 */
export function classifyRun({ status, report }) {
  if (status === 0) return { ok: true, run: extractRun(report) };
  if (typeof status !== "number") return { ok: false, retry: false, status, reason: "süre aşımı ya da sinyal" };
  const code = report?.runtimeError?.code;
  if (typeof code !== "string") return { ok: false, retry: false, status, reason: "rapor yok ya da runtimeError yok" };
  if (RETRYABLE_TOOL_ERRORS.includes(code)) return { ok: false, retry: true, status, code, reason: `araç hatası ${code}` };
  return { ok: false, retry: false, status, code, reason: `izin listesinde olmayan hata ${code}` };
}

/**
 * Bir hücrenin (rota x kip) ölçüm döngüsü. runOnce(slot, attempt) -> {ok:true, run} | {ok:false, retry, status, code?}.
 * Yalnız retry:true (izin listesindeki araç hatası) yeniden denenir; ok:true ölçüm puanı ne olursa olsun
 * asla yeniden denenmez ya da atılmaz. Denemeler tükenirse ya da retry:false ise yuva geçersiz sayılır (eski davranış).
 * Dönen: {runs, toolRetries}; runs evaluate()e verilir (eşik/medyan/asgari koşu orada, değişmedi).
 * @param {{runsPer: number, runOnce: (slot: number, attempt: number) => any, maxRetries?: number, log?: (message: string) => void, label?: string}} opts
 */
export function measureCell({ runsPer, runOnce, maxRetries = MAX_TOOL_RETRIES, log = () => {}, label = "" }) {
  const runs = [];
  let toolRetries = 0;
  for (let slot = 1; slot <= runsPer; slot++) {
    for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
      const res = runOnce(slot, attempt);
      if (res.ok) {
        runs.push(res.run);
        break;
      }
      const last = attempt > maxRetries;
      const retry = res.retry === true && !last;
      const why = (res.code ? `${res.code}, exit ${res.status}` : `exit ${res.status}`) + (res.reason ? `; ${res.reason}` : "");
      const tail = retry ? ", yeniden denenecek" : res.retry === true ? ", denemeler tükendi, yuva geçersiz" : ", yeniden denenmez, yuva geçersiz";
      log(`lighthouse başarısız: ${label} #${slot} deneme ${attempt}/${maxRetries + 1} (${why})${tail}`);
      if (!retry) break;
      toolRetries++;
    }
  }
  return { runs, toolRetries };
}

/**
 * YL-081g: one run before the first counted one. Right after the build the machine is still busy: the first run had a
 * machine speed (benchmarkIndex) of 666 and 964 where the later ones had about 2900, and once the browser did not start.
 * Which run is left out is fixed beforehand, never chosen by its score; its figures are reported, and `--runs` counted
 * runs follow it with the same limits. A failed warm-up decides nothing.
 */
export function warmUp(runOnce) {
  let res;
  try {
    res = runOnce("warmup", 1);
  } catch (error) {
    res = { ok: false, reason: String(error?.message ?? error) };
  }
  const whole = (v) => (typeof v === "number" ? Math.round(v) : "-");
  return res.ok
    ? `Warm-up, not counted: performance ${whole(res.run.performance)}, TBT ${whole(res.run.tbt)} ms, LCP ${whole(res.run.lcp)} ms`
    : `Warm-up, not counted: failed (${res.reason ?? "no reason given"})`;
}

/** Yeşil koşuda da görünür: araç hatası yeniden denemesi olan hücreler için ::notice satırları. */
export function toolRetryNotices(results) {
  return results.filter((r) => r.toolRetries > 0).map((r) => `::notice title=Lighthouse ${r.route} ${r.preset}::araç hatası (${RETRYABLE_TOOL_ERRORS.join(", ")}) yeniden denemesi: ${r.toolRetries}`);
}

/** Lighthouse JSON -> {performance, accessibility, tbt, lcp, cls}. */
export function extractRun(lhr) {
  const score = (id) => (typeof lhr.categories?.[id]?.score === "number" ? Math.round(lhr.categories[id].score * 100) : null);
  const audit = (id) => (typeof lhr.audits?.[id]?.numericValue === "number" ? lhr.audits[id].numericValue : null);
  return {
    performance: score("performance"),
    accessibility: score("accessibility"),
    tbt: audit("total-blocking-time"),
    lcp: audit("largest-contentful-paint"),
    cls: audit("cumulative-layout-shift"),
  };
}

// ---- CLI -----------------------------------------------------------------
function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : fallback;
}

async function waitReady(url, ms = 60_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const res = await fetch(url, { redirect: "manual" });
      if (res.status < 500) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`sunucu hazır olmadı: ${url}`);
}

async function main() {
  const runsPer = Number(arg("runs", "3"));
  const routes = arg("routes", "/tr,/en,/en/lab").split(",");
  const presets = arg("presets", "mobile,desktop").split(",");
  const port = Number(arg("port", "4191"));
  const out = path.resolve(arg("out", "lighthouse-results"));
  const external = arg("base-url");
  const base = external ?? `http://localhost:${port}`;
  mkdirSync(path.join(out, "raw"), { recursive: true });

  let server;
  let warm = "";
  const results = [];
  try {
    if (!external) {
      const nextBin = path.resolve("node_modules/next/dist/bin/next");
      server = spawn(process.execPath, [nextBin, "start", "-p", String(port)], { stdio: "ignore", env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1" } });
    }
    await waitReady(`${base}${routes[0]}`);
    for (const route of routes) {
      for (const preset of presets) {
        const runOnce = (i, attempt) => {
          // Deneme başına ayrı dosya (ilk deneme eski adı korur); bayat/yarım dosyadan puan okunmaz.
          const suffix = attempt > 1 ? `-r${attempt - 1}` : "";
          const file = path.join(out, "raw", `${route.replace(/\W+/g, "") || "root"}-${preset}-${i}${suffix}.json`);
          rmSync(file, { force: true });
          const args = ["--yes", `lighthouse@${LIGHTHOUSE_VERSION}`, `${base}${route}`, "--output=json", `--output-path=${file}`,
            "--only-categories=performance,accessibility", "--quiet", "--chrome-flags=--headless=new --no-sandbox"];
          if (preset === "desktop") args.push("--preset=desktop");
          const res = spawnSync("npx", args, { stdio: ["ignore", "ignore", "inherit"], timeout: 180_000 });
          const status = res.status ?? res.signal ?? res.error?.code ?? null;
          // Çıkış 0: eskisi gibi, bozuk/eksik dosya fırlatır (koşu kırmızı).
          if (res.status === 0) return classifyRun({ status: 0, report: JSON.parse(readFileSync(file, "utf8")) });
          // Düşen çağrı: rapor SİLİNMEDEN önce okunur (runtimeError.code), sonra tanı için -failed adıyla saklanır.
          let report = null;
          try { report = JSON.parse(readFileSync(file, "utf8")); } catch {}
          try { renameSync(file, file.replace(/\.json$/, "-failed.json")); } catch {}
          return { ...classifyRun({ status: res.status, report }), status };
        };
        if (!warm) {
          warm = warmUp(runOnce);
          console.log(warm);
        }
        const { runs, toolRetries } = measureCell({ runsPer, runOnce, log: console.error, label: `${route} ${preset}` });
        results.push({ route, ...evaluate(preset, runs, THRESHOLDS, runsPer), toolRetries });
      }
    }
  } catch (error) {
    const report = failureReport(error?.message ?? error);
    writeFileSync(path.join(out, "results.json"), JSON.stringify(report.json, null, 2) + "\n");
    writeFileSync(path.join(out, "summary.md"), report.markdown);
    console.log(report.markdown);
    console.log(report.annotation);
    server?.kill("SIGTERM");
    process.exit(1);
  }
  server?.kill("SIGTERM");
  const pass = overallPass(results);
  writeFileSync(path.join(out, "results.json"), JSON.stringify({ lighthouse: LIGHTHOUSE_VERSION, thresholds: THRESHOLDS, pass, results }, null, 2) + "\n");
  const md = `${toMarkdown(results)}\n${warm}\n`;
  writeFileSync(path.join(out, "summary.md"), md);
  console.log(md);
  for (const line of annotations(results)) console.log(line);
  for (const line of toolRetryNotices(results)) console.log(line);
  process.exit(pass ? 0 : 1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(`lighthouse: ${e.message}`); process.exit(1); });
}
