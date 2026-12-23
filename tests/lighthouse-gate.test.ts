import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { annotations, failureReport, classifyRun, measureCell, MAX_TOOL_RETRIES, RETRYABLE_TOOL_ERRORS, toolRetryNotices, minRuns, evaluate, median, overallPass, extractRun, toMarkdown, warmUp } from "../scripts/lighthouse.mjs";

const run = (performance: number, accessibility: number) => ({ performance, accessibility, tbt: 100, lcp: 2000, cls: 0 });

describe("lighthouse kapısı", () => {
  it("medyan: tek, çift, sırasız, boş", () => {
    expect(median([90, 70, 80])).toBe(80);
    expect(median([70, 90, 80, 100])).toBe(85);
    expect(median([5])).toBe(5);
    expect(median([])).toBeNull();
    expect(median([null, Number.NaN] as unknown as number[])).toBeNull();
  });

  it("eşik geçti: medyan tek bir kötü koşudan etkilenmez", () => {
    const r = evaluate("mobile", [run(85, 100), run(40, 100), run(82, 96)]);
    expect(r.medians.performance).toBe(82);
    expect(r.pass).toBe(true);
    expect(r.failures).toEqual([]);
  });

  it("eşik kaldı: perf ve a11y ayrı ayrı raporlanır", () => {
    const r = evaluate("desktop", [run(79, 94), run(79, 94), run(79, 94)]);
    expect(r.pass).toBe(false);
    expect(r.failures).toHaveLength(2);
    expect(r.status).toBe("kaldı");
  });

  it("sınır değerleri geçer (80 / 95)", () => {
    expect(evaluate("mobile", [run(80, 95)], undefined, 1).pass).toBe(true);
  });

  it("boş girdi kalır, bilinmeyen preset hata verir", () => {
    const r = evaluate("mobile", []);
    expect(r.pass).toBe(false);
    expect(r.medians.performance).toBeNull();
    expect(() => evaluate("tablet", [run(90, 100)])).toThrow();
    expect(overallPass([])).toBe(false);
  });

  it("extractRun ve markdown", () => {
    const lhr = { categories: { performance: { score: 0.876 }, accessibility: { score: 1 } }, audits: { "total-blocking-time": { numericValue: 123 } } };
    expect(extractRun(lhr)).toMatchObject({ performance: 88, accessibility: 100, tbt: 123, lcp: null });
    const md = toMarkdown([{ route: "/tr", ...evaluate("mobile", [run(90, 100)], undefined, 1) }]);
    expect(md).toContain("| /tr | mobile | 1/1 | 90 | 100 |");
    expect(md).toContain("GEÇTİ");
  });

  it("kısmi koşu geçti sayılmaz (3 hedefte 1 başarılı = eksik), 2 yeterli", () => {
    const one = evaluate("mobile", [run(95, 100)], undefined, 3);
    expect(one.status).toBe("eksik");
    expect(one.pass).toBe(false);
    expect(evaluate("mobile", [run(95, 100), run(90, 100)], undefined, 3).pass).toBe(true);
    expect(minRuns(3)).toBe(2);
    expect(minRuns(1)).toBe(1);
  });

  it("null skorlu koşu elenir; medyanlar aynı kümeden gelir", () => {
    const runs = [run(90, 100), { performance: 10, accessibility: null }, { performance: null, accessibility: 100 }, run(70, 96)];
    const r = evaluate("mobile", runs as never, undefined, 3);
    expect(r.runs).toBe(2);
    expect(r.medians.performance).toBe(80);
    expect(r.medians.accessibility).toBe(98);
  });

  it("annotation ve hata yolu raporu", () => {
    const bad = { route: "/tr", ...evaluate("mobile", [run(50, 100), run(50, 100), run(50, 100)]) };
    expect(annotations([bad])[0]).toMatch(/^::warning title=Lighthouse \/tr mobile::kaldı/);
    expect(annotations([{ route: "/tr", ...evaluate("mobile", [run(90, 100), run(90, 100)]) }])).toEqual([]);
    expect(annotations([])).toHaveLength(1);
    const f = failureReport("sunucu hazır olmadı\nx");
    expect(f.markdown).toContain("Ölçüm alınamadı: sunucu hazır olmadı");
    expect(f.json.pass).toBe(false);
    expect(f.annotation.startsWith("::warning")).toBe(true);
    expect(f.annotation).not.toContain("\n");
  });

  it("CI işi bloklayıcıdır: continue-on-error yok, ad 'bloklamaz' demez (WEB-028)", () => {
    const ci = readFileSync(path.resolve(import.meta.dirname, "../.github/workflows/ci.yml"), "utf8");
    const start = ci.indexOf("\n  lighthouse:\n");
    expect(start).toBeGreaterThan(-1);
    const next = ci.indexOf("\n  leads-open-e2e:\n", start);
    const job = ci.slice(start, next > -1 ? next : undefined);
    expect(job).not.toMatch(/continue-on-error/);
    expect(job).not.toMatch(/bloklamaz/);
    expect(job).toContain("node scripts/lighthouse.mjs --runs 3");
  });

  describe("warm-up before the first counted run (YL-081g)", () => {
    it("runs once, reports its figures and hands no result on", () => {
      const calls: unknown[][] = [];
      const line = warmUp((...given: unknown[]) => { calls.push(given); return { ok: true, run: run(59, 100) }; });
      expect(calls).toEqual([["warmup", 1]]);
      expect(line).toBe("Warm-up, not counted: performance 59, TBT 100 ms, LCP 2000 ms");
    });

    it("a warm-up that fails or throws decides nothing", () => {
      expect(warmUp(() => ({ ok: false, reason: "no browser" }))).toBe("Warm-up, not counted: failed (no browser)");
      expect(warmUp(() => { throw new Error("broken file"); })).toBe("Warm-up, not counted: failed (broken file)");
    });

    it("comes once, before the counting, and stands in the report; the counted runs stay as many as asked for", () => {
      const source = readFileSync(path.resolve(import.meta.dirname, "../scripts/lighthouse.mjs"), "utf8");
      const main = source.slice(source.indexOf("async function main()"));
      expect(main.match(/warmUp\(/g)).toHaveLength(1);
      expect(main).toMatch(/if \(!warm\) \{\s+warm = warmUp\(runOnce\);\s+console\.log\(warm\);\s+\}\s+const \{ runs, toolRetries \} = measureCell\(\{ runsPer, runOnce,/);
      expect(main).toContain("${toMarkdown(results)}\\n${warm}");
    });
  });

  describe("araç hatası yeniden denemesi (WEB-232)", () => {
    const fail = { ok: false as const, status: 1, retry: true, code: "NO_NAVSTART" };
    const good = (p: number, a = 100) => ({ ok: true as const, run: run(p, a) });
    const cell = (script: (slot: number, attempt: number) => { ok: boolean; status?: number; run?: unknown }) => {
      const calls: Array<[number, number]> = [];
      const logs: string[] = [];
      const out = measureCell({ runsPer: 3, runOnce: (s: number, a: number) => (calls.push([s, a]), script(s, a)) as never, log: (m: string) => { logs.push(m); }, label: "/en mobile" });
      return { ...out, calls, logs, ev: evaluate("mobile", out.runs, undefined, 3) };
    };

    it("sabit: yuva başına en çok 2 ek deneme", () => {
      expect(MAX_TOOL_RETRIES).toBe(2);
    });

    it("(a) hata yok: yuva başına tek çağrı, toolRetries 0", () => {
      const r = cell(() => good(90));
      expect(r.calls).toHaveLength(3);
      expect(r.toolRetries).toBe(0);
      expect(r.runs).toHaveLength(3);
      expect(r.logs).toEqual([]);
      expect(r.ev.pass).toBe(true);
    });

    it("(b) bir yuva bir kez düşer sonra başarır: 3 geçerli ölçüm, toolRetries 1", () => {
      const r = cell((s, a) => (s === 2 && a === 1 ? fail : good(90)));
      expect(r.runs).toHaveLength(3);
      expect(r.toolRetries).toBe(1);
      expect(r.calls).toHaveLength(4);
      expect(r.logs).toHaveLength(1);
      expect(r.logs[0]).toContain("/en mobile #2 deneme 1/3");
      expect(r.ev.runs).toBe(3);
    });

    it("(c) bir yuva üç denemede de düşer: yuva geçersiz, 2/3 ile eskisi gibi sonuç", () => {
      const r = cell((s) => (s === 1 ? fail : good(90)));
      expect(r.calls.filter(([s]) => s === 1)).toHaveLength(3);
      expect(r.runs).toHaveLength(2);
      expect(r.toolRetries).toBe(2);
      expect(r.ev.runs).toBe(2);
      expect(r.ev.pass).toBe(true);
    });

    it("(d) iki yuva tümden düşer: eksik ölçüm, KALDI", () => {
      const r = cell((s) => (s <= 2 ? fail : good(95)));
      expect(r.runs).toHaveLength(1);
      expect(r.calls).toHaveLength(7);
      expect(r.toolRetries).toBe(4);
      expect(r.ev.status).toBe("eksik");
      expect(r.ev.pass).toBe(false);
      expect(overallPass([{ route: "/en", ...r.ev }])).toBe(false);
    });

    it("(e) puanı eşik altı ama raporu olan ölçüm yeniden DENENMEZ ve kapı KALDI", () => {
      const r = cell(() => good(40));
      expect(r.calls).toHaveLength(3);
      expect(r.calls.every(([, a]) => a === 1)).toBe(true);
      expect(r.toolRetries).toBe(0);
      expect(r.runs).toHaveLength(3);
      expect(r.ev.status).toBe("kaldı");
      expect(r.ev.pass).toBe(false);
    });

    it("özet: yeniden deneme yalnız sıfırdan büyükse görünür; sütunlar bozulmaz", () => {
      const base = { route: "/en", ...evaluate("desktop", [run(90, 100)], undefined, 1) };
      expect(toMarkdown([{ ...base, toolRetries: 0 }])).not.toContain("Araç hatası");
      const md = toMarkdown([{ ...base, toolRetries: 1 }]);
      expect(md).toContain("Araç hatası yeniden denemesi: /en desktop 1");
      expect(md).toContain("| /en | desktop | 1/1 | 90 | 100 |");
    });
  });

  describe("classifyRun ve izin listesi (WEB-232 v2)", () => {
    const rep = (code: string) => ({ runtimeError: { code, message: "x" }, categories: {}, audits: {} });
    it("izin listesi yalnız NO_NAVSTART", () => {
      expect(RETRYABLE_TOOL_ERRORS).toEqual(["NO_NAVSTART"]);
    });
    it("(a) çıkış 0 + düşük puan: ok, yeniden deneme yok", () => {
      const r = classifyRun({ status: 0, report: { categories: { performance: { score: 0.1 }, accessibility: { score: 0.5 } }, audits: {} } });
      expect(r).toMatchObject({ ok: true, run: { performance: 10, accessibility: 50 } });
      expect(r).not.toHaveProperty("retry");
    });
    it("(b) çıkış 1 + NO_NAVSTART: yeniden denenir", () => {
      expect(classifyRun({ status: 1, report: rep("NO_NAVSTART") })).toMatchObject({ ok: false, retry: true, code: "NO_NAVSTART" });
    });
    it("(c) çıkış 1 + site kaynaklı kodlar: yeniden denenmez", () => {
      for (const code of ["ERRORED_DOCUMENT_REQUEST", "FAILED_DOCUMENT_REQUEST", "PAGE_HUNG", "NO_FCP"]) {
        expect(classifyRun({ status: 1, report: rep(code) })).toMatchObject({ ok: false, retry: false, code });
      }
    });
    it("(d) çıkış 1 + rapor yok / runtimeError yok: yeniden denenmez", () => {
      expect(classifyRun({ status: 1, report: null })).toMatchObject({ ok: false, retry: false });
      expect(classifyRun({ status: 1, report: { categories: {} } })).toMatchObject({ ok: false, retry: false });
    });
    it("(e) status null (süre aşımı/sinyal): yeniden denenmez", () => {
      expect(classifyRun({ status: null, report: rep("NO_NAVSTART") })).toMatchObject({ ok: false, retry: false });
    });
    it("(WEB-244 a) çıkış 0 + null rapor: eskisi gibi fırlatır, geçersiz yuva sayılmaz", () => {
      expect(() => classifyRun({ status: 0, report: null })).toThrow();
    });
    it("(WEB-244 b) sayı olmayan status (SIGTERM, ETIMEDOUT, undefined): rapor NO_NAVSTART dese de yeniden denenmez", () => {
      for (const status of ["SIGTERM", "ETIMEDOUT", undefined, "1"]) {
        expect(classifyRun({ status: status as never, report: rep("NO_NAVSTART") })).toMatchObject({ ok: false, retry: false });
      }
    });
    it("(WEB-244 c) reason günlüğe yazılır, özet izin listesini söyler", () => {
      const logs: string[] = [];
      measureCell({
        runsPer: 2,
        maxRetries: 0,
        log: (m: string) => { logs.push(m); },
        label: "/tr mobile",
        runOnce: (s: number) => (s === 1 ? classifyRun({ status: 1, report: null }) : classifyRun({ status: 1, report: rep("PAGE_HUNG") })) as never,
      });
      expect(logs[0]).toContain("rapor yok ya da runtimeError yok");
      expect(logs[1]).toContain("izin listesinde olmayan hata PAGE_HUNG");
      const base = { route: "/en", ...evaluate("desktop", [run(90, 100)], undefined, 1), toolRetries: 1 };
      expect(toMarkdown([base])).toContain("(araç hatası NO_NAVSTART;");
      RETRYABLE_TOOL_ERRORS.push("YENI_KOD");
      try {
        expect(toMarkdown([base])).toContain("(araç hatası NO_NAVSTART, YENI_KOD;");
      } finally {
        RETRYABLE_TOOL_ERRORS.pop();
      }
      expect(RETRYABLE_TOOL_ERRORS).toEqual(["NO_NAVSTART"]);
    });
    it("(f) hücre: iki yuvada site kaynaklı hata, yeniden deneme çağrısı 0, 1/3 eksik ölçüm KALDI", () => {
      const calls: Array<[number, number]> = [];
      const { runs, toolRetries } = measureCell({
        runsPer: 3,
        runOnce: (s: number, a: number) => (calls.push([s, a]), s <= 2 ? classifyRun({ status: 1, report: rep("PAGE_HUNG") }) : { ok: true, run: run(95, 100) }),
      });
      expect(calls).toHaveLength(3);
      expect(toolRetries).toBe(0);
      const ev = evaluate("mobile", runs, undefined, 3);
      expect(ev.runs).toBe(1);
      expect(ev.status).toBe("eksik");
      expect(ev.pass).toBe(false);
    });
    it("maxRetries 0: eski davranış, yuva başına tek çağrı", () => {
      const calls: number[] = [];
      measureCell({ runsPer: 3, maxRetries: 0, runOnce: (s: number) => (calls.push(s), { ok: false, retry: true, status: 1 }) });
      expect(calls).toEqual([1, 2, 3]);
    });
    it("yeniden deneme bildirimi yalnız sıfırdan büyükse", () => {
      expect(toolRetryNotices([{ route: "/en", preset: "mobile", toolRetries: 0 }])).toEqual([]);
      expect(toolRetryNotices([{ route: "/en", preset: "mobile", toolRetries: 2 }])[0]).toMatch(/^::notice title=Lighthouse \/en mobile::/);
    });
  });
});
