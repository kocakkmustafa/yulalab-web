# Mobil LCP kaynağı (WEB-P0-03a3)

Durum: ölçüm ve küçük düzeltme tamam; LCP'de anlamlı düşüş YOK. Kök neden belgelendi, büyük düzeltme öneri olarak bırakıldı.
Ortam: yerel üretim derlemesi, `/tr`, Lighthouse 12.8.2 varsayılan mobil emülasyon (simulated throttling), Chrome headless. Taban: 03a2 ucu (27a00d8). Ham JSON repo dışında (scratch `2026-11-08-web-p0-03a3/lh/`).

## LCP öğesi ve kırılım (03a2 sonrası taban, medyan koşu)
- LCP öğesi: `section#experience-hero > h1` ("Az sayıda ürün. Uzun süre düşünülmüş."), metin; görsel yok. h1 SSR HTML'de var, başlangıçta `opacity: 0` yok, yükleyici/açılış kartı mobilde yok (03a2).
- Gözlenen (kısıtsız) FCP = LCP = 149 ms; yani sayfa gerçekte hızlı boyuyor.
- Simüle edilen: FCP 1523 ms, LCP 4235 ms. Lighthouse kırılımı: TTFB 456 ms (%11), kaynak yükleme gecikmesi 0, kaynak süresi 0, render gecikmesi ~3779 ms (%89). Render gecikmesi bir kaynak beklemesi değil; simülasyonun kötümser grafiği.
- Uygulanan kısıt (`--throttling-method=devtools`, 2 koşu): FCP = LCP = 2954 / 2924 ms, Perf 0.86 / 0.87. Yani gerçek kısıtlı ağda LCP ilk boyamayla aynı anda (~2.9 sn) ve render-blocking CSS + ağ gecikmesinden gelir; 4.2 sn simülasyon artefaktıdır.
- İlk HTML: 42,5 KB (sıkıştırılmış). Sunucu yanıtı 11 ms. Render-blocking: 3 CSS (15,9 + 14,4 + 2,1 KB), Lighthouse tahmini kazanç ~450-490 ms. Yazı tipi: 4 aile, `display: swap` (font-display denetimi temiz); ana sayfada 7 woff2 önyükleniyor (~260 KB). JS 238 KB (3D yok). Ana iş parçacığı 1,0 sn, bootup 0,4 sn.

## Hipotezler
| Hipotez | Sonuç | Kanıt |
|---|---|---|
| Açılış yükleyicisi / opacity-0 hero metni LCP'yi geciktiriyor | Elendi | h1 statik SSR metni, opacity 1; gözlenen LCP 149 ms |
| Yazı tipi `display` engelliyor | Elendi | `display: swap`, font-display denetimi 1 (temiz) |
| Tek bir kaynak türü simüle LCP'yi belirliyor | Elendi | Engelleme probları (simüle LCP, 2 koşu): JS yok 3488/3688; yazı tipi yok 3783/3678; CSS yok 4077/4421; taban 4235. Hiçbiri tek başına ~4,2 sn'yi çözmüyor |
| Boyamadan önce yüklenen toplam bayt (HTML 42 + CSS 32 + yazı tipi ~260 + JS 238 KB ≈ 570 KB) simüle LCP'yi şişiriyor | Doğrulandı (dolaylı) | Lantern'in kötümser grafiği boyamadan önce başlayan tüm istekleri sayar; her kaynak türü yavaş 4G'de payını ekler |

## Yapılan
- `Space Grotesk` önyüklemesi kapatıldı (`preload: false`, `src/app/[locale]/layout.tsx`). Yalnız ürün sayfalarında kullanılıyor (`font-grotesk`); ana sayfada önyüklenen woff2 7 → 5 (~43 KB az). Görsel/davranış aynı (font-face duruyor, kullanılan sayfada istek zamanı yüklenir, `swap`).
- Etki: simüle mobil LCP 4235 → 4233 ms (3 koşu medyanı; [4432,4235,4136] → [4114,4240,4233]). Anlamlı düşüş yok; değişiklik ölçülebilir kazanç getirmedi, yalnız gereksiz önyükleme kalktı.

## Yapılmayan
- CSS satır içi alma (`experimental.inlineCss`): render-blocking 3 CSS'i kaldırır (~450-490 ms tahmin), ancak HTML'i ~32 KB şişirir, her sayfa için önbelleği bozar, deneysel bayrak: bu bilet için "küçük, düşük riskli" ölçüsünü aşar. Ölçülmedi.
- Inter/Manrope latin-ext önyüklemesini dile göre ayırma, yazı tipi alt kümeleme/statik ağırlık: Türkçe latin-ext gerektirir; kapsam dışı.
- JS bölme (238 KB): Lantern pozitif etkisi olası ancak büyük değişiklik.

## Lighthouse (aynı yerel derleme, medyan [3 koşu])
| Durum | Biçim | Perf | LCP ms | TBT ms | CLS | JS KB | uptime yükü (1 dk) |
|---|---|---|---|---|---|---|---|
| Önce (03a2 ucu) | mobil | 83 [79,83,85] | 4235 | 160 | 0 | 238 | 96,8 → 91,5 |
| Sonra (bu değişiklik) | mobil | 84 [81,84,84] | 4233 | 130 | 0 | 238 | 52,6 → 44,3 |
| Sonra | masaüstü | 92 [91,92,93] | 1066 | 107 | 0 | 539 | 53,6 → 69,8 |

Yük >60 olan koşular (önce mobil; masaüstü sonu) KIYASLANAMAZ: 83 vs 84 ve TBT farkı gürültü içindedir. Masaüstü "önce" ölçülmedi (NOT_TESTED, tur sınırı); masaüstü kodu bu değişiklikle yalnız kullanılmayan bir önyükleme etiketini kaybetti, JS 539 KB aynı. Mobil Perf ≥ 80 korundu.

## Kalan açık neden ve önerilen sonraki bilet
Simüle LCP'nin kalan ~4,2 sn'si boyamadan önce yüklenen toplam bayttan ve 3 render-blocking CSS'ten gelir. Öneri: `WEB-P0-03a4 — ana sayfa kritik yol bayt bütçesi`: (1) `inlineCss` denemesi (ölçüm + önbellek etkisi), (2) ana sayfa dışı CSS'in bölünmesi (15,9 + 14,4 KB), (3) yazı tipi önyüklemesini dile göre azaltma, (4) hydration JS'in `/` için bölünmesi. Her adım ayrı ölçülmeli. UNKNOWN: gerçek cihaz LCP'si (CrUX/RUM yok); boş makinede kesin ölçüm.

## Tur 5 (WEB-008, 2026-12-17): kök neden kesinleşti, simüle LCP ≤ 2,5 s bu mimaride ulaşılamaz

Ortam: yerel üretim derlemesi (`main` `eca3c6bd` + #375), Lighthouse 12.8.2, CI ile aynı betik ve ayar (`scripts/lighthouse.mjs`, mobil, simüle kısıt). Makine yükü 5-8 (gürültü ±150 ms).

**Mekanizma (Lantern kaynağından okundu, `LargestContentfulPaint.getOptimisticGraph`/`getPessimisticGraph` → `FirstContentfulPaint.getFirstPaintBasedGraph`).** Simüle LCP grafiği, gözlenen (kısıtsız) LCP anından önce biten her ağ isteğini ve o andan önce değerlendirilen her betiği içerir; düşük öncelikli görseller dışında tür ayrımı yoktur. Yerelde sayfa ~100 ms'de boyanır, o ana kadar HTML, 2 CSS, 2 önyüklü yazı tipi, 2 mono yazı tipi ve 11 JS parçası inmiş ve değerlendirilmiştir. Bu yüzden simüle LCP, ~300 KB'ın yavaş 4G'de (150 ms RTT, 1,6 Mbit/s, bant genişliği eşzamanlı isteklere bölünür) inme süresidir; h1 metni gerçekte bunları beklemez (simüle FCP 1,2-1,4 s).

**Ölçümler (3 koşu medyanı).**

| Ölçü | `/tr` | `/en` | `/en/lab` |
|---|---|---|---|
| CI, `main` önce (koşu 49758064199) | 2750 | 2993 | 2874 |
| Yerel, simüle, `main`+#375 | 2974 | 2809 | 2804 |
| Yerel, UYGULANAN kısıt (`--throttling-method=devtools`, aynı yavaş 4G + 4x CPU) | 2218 | 1621 | 1616 |

`/tr` ölçümü `/` adresine 307 yönlendirmesi içerir (Türkçe dil öneki yok); fazladan bir gidiş-dönüş: simülede ~165 ms, uygulanan kısıtta ~600 ms.

**Ne-olursa analizi** (kaydedilmiş Lighthouse artefaktında yalnız istek boyutu küçültülüp `lighthouse -A` ile yeniden hesaplandı; Lantern 150 ms adımlarla sıçrar):

| Senaryo | `/en` LCP | `/tr` LCP |
|---|---|---|
| Olduğu gibi | 2825 | 2964 |
| HTML yarıya (FCP de değişmedi; Lantern ana belge boyutunu başka alandan okuyor olabilir, doğrulanmadı) | 2825 | - |
| CSS yarıya | 2825 (FCP 1209 → 1063) | - |
| 4 yazı tipi dosyası yok | 2525 | - |
| react-dom parçası (55 KB) yok | 2525 | - |
| Next çalışma zamanı (47 KB) yok | 2675 | - |
| Çerçeve dışı tüm uygulama JS'i (~50 KB) yok | 2675 | - |
| Yazı tipleri + çerçeve dışı JS yok | 2225 | 2361 |
| Yazı tipleri + tüm JS yok | - | 1810 |

Gerçek istek engelleme koşuları da aynı yönde: yazı tipi engeli gözlenen zamanlamayı değiştirdiği için etkisiz görünür (2805-2831); küçük parçalar (13 KB) ve framer parçası (11 KB) engellenince değişim yok; react-dom engellenince 2560; CPU yavaşlatması 1 yapılınca yalnız 2740 (CPU belirleyici değil).

**Denenen ve geri alınan:** Hanken Grotesk önyüklemesi kapatıldı: `/en` 2809 → 2665, `/en/lab` 2804 → 2670 ama `/tr` 2974 → 3041 ve simüle FCP 1207 → 1515 (yazı tipleri CSS'ten sonra VeryHigh öncelikle keşfedilip FCP grafiğine girer). Net kazanç yok, geri alındı; önyükleme kararı (`tests/font-preload-decision.test.ts`) değişmedi.

**Sonuç.** `/tr` için 2,5 s'nin altına inmek, tüm yazı tiplerini ve çerçeve dışındaki tüm uygulama JS'ini boyamadan önceki pencereden çıkarmayı gerektirir; bu bile 2361 ms verir. Kalan yollar ya tasarımı değiştirir (yazı tipini ilk boyamadan sonra devreye almak: her ilk açılışta görünür yazı tipi değişimi) ya da ölçüyü. Uygulanan kısıtla ölçülen LCP üç rotada da hedefin altında (en kötü `/tr` 2218 ms). Karar kurucuya/Üst'e: (a) LCP ölçütünün kanıtı uygulanan kısıtla (ya da canlıda gerçek kullanıcı ölçümüyle, WEB-042) mi okunacak, (b) Türkçe ana sayfa `/tr` yerine kanonik `/` ile mi ölçülecek. Perf ≥ 80 ve a11y ≥ 95 kapısı ve eşikleri DEĞİŞMEDİ.

## 2026-12-22: only the needed typeface files and motion code early (YL-041b)

The table above names the typeface files as one of the two things in the window before the paint. They are now asked for per language (`src/lib/font-preload.ts`), with the same faces, files and fallback numbers:

| Language | Preloaded before | Preloaded now |
|---|---|---|
| tr, pl | latin 34.7 KB + latin-ext 19.6 KB | latin + a file of 5.2 KB with the 21 letters these two alphabets need (`hanken-grotesk-latin-tr-pl-….woff2`, since YL-041 on 2026-12-23) |
| en, es-419, pt-BR, de, fr, it, id | the same two | latin only |
| ar, hi, ja, ko, zh-Hans | the same two | none: `globals.css` sets these languages in system fonts |

A letter outside the preloaded file still loads its file when it is on the page. This is not the attempt that was taken back above: the file a language is set in keeps its preload.

The animation features of framer-motion (about 19 KB) and the site's smooth wheel scrolling came straight after hydration. They now wait for the load event and a quiet moment, or for the visitor's first action (`src/lib/after-first-view.ts`).

Tests that are red with the old loading: `tests/font-preload-decision.test.ts`, `tests/after-first-view.test.tsx`. In the built site: `e2e/mono-font-fallback.spec.ts`, `e2e/helpers/first-view-requests.ts`. The effect on the numbers is measured by `docs/operations/speed-comparison.md`; no number is claimed here before that run.

## 2026-12-22: page texts per section (YL-041)

Every page carried the texts of every form and demo in its HTML (about 17.8 KB of JSON on `/en`). The root layout now hands out only what every page needs, and the sections with forms or demos add their own in a small layout (`src/i18n/client-namespaces.ts`, `src/components/layout/SegmentMessages.tsx`; tests: `tests/client-namespaces.test.ts`, `tests/segment-messages.test.tsx`).

Estimate for the home page with the 3D opening on, made by cutting these texts out of the finished HTML of an earlier build, not by a new build (KB = 1024 bytes):

| Page | gzip before | gzip after | Brotli before | Brotli after |
|---|---|---|---|---|
| `/` (tr) | 45.9 | 39.5 | 31.2 | 26.4 |
| `/en` | 44.0 | 37.9 | 29.4 | 25.0 |
| largest of the other twelve (hi) | 52.2 | 44.2 | 32.9 | 27.5 |

With gzip tr, en and id are below 40 KB and eleven languages stay above it (40.1 to 44.2); with Brotli all fourteen are below 28 KB.

## 2026-12-23: script sizes and their limits (YL-041)

**`eca3c6bd` against `6430330b`: 176.6 to 205.0 KB of scripts on `/en` with the 3D opening off, 214.0 to 244.4 KB with it on.** Compared file by file with finished builds that have the same file names:
- The React core inside Next grew from 54.1 to 71.7 KB (19.2 canary to 19.3 canary, with Next 15.5 to 16.5.2); most of the rest is the new build runtime. WEB-123 measured the update alone on one and the same code: 144734 to 175513 B on `/`, about 30 KB, which is about the size of the whole growth.
- The visit count, the speed measurement and the consent choice are in no first-load file while they are off.
- 19 KB of animation code are fetched after hydration; the section above moves them behind the load event.

The framework part cannot be taken out, only made up for. Largest parts of our own in the first load: next-intl 13 KB (most of it the parser for plural rules), and with the 3D opening on the wheel scrolling of `useSmoothScroll.ts` (about 8 KB). The limits in `scripts/quality/js-budget.mjs` are lowered to today's size plus about 5 %, and the page with the 3D opening has a limit for the first time.

## 2026-12-23: what a page carries only once (YL-041)

Calculated from a finished build, not yet measured in a speed run:
- The structured data stands in the HTML and no longer in the page data beside it (`StructuredData.tsx`). Repeated class lists of the home scenes have one name each (`home-…` in `globals.css`). `/` goes from 41.7 to about 39.5 KB with the 3D opening on, `/en` from 40.2 to about 38 KB; German stays just above 40 KB and Hindi at about 43 KB with gzip. The style sheet grows by about 0.8 KB, once for all pages.
- The browser fills the gaps of its texts with `src/i18n/format-message.browser.ts` instead of the full message parser: 9.0 KB less script on every page. The server keeps the parser.

Why the modelled largest paint was 8 to 245 ms over 2500 with the opening off (run of 2026-12-22): the model counts every byte that arrives before the paint, scripts included, about 5 ms per KB. On `/tr` about 180 ms of it are the redirect to `/`; the speed comparison therefore also models `/`. On `/en` and `/en/lab` it was the second typeface file. With the line really slowed down, all four pages were under 2500 ms.

## 2026-12-23: what the model still counted before the paint (YL-041, after the second speed run)

Phone, opening off, median of nine: `/` 2440, `/en` 2275, `/tr` 2589, `/en/lab` 2793 ms; really applied 1794, 1714, 2348 and 1634. The model has two levels (`docs/operations/speed-comparison.md`), and its cost goes in steps of about 150 ms per round trip, so a file of 2 KB costs as much as one of 10 KB.
- **IBM Plex Mono after the first paint** (`src/lib/mono-later.ts`). It was not preloaded, but the first layout asked for it, one file in English and two in Turkish. Until the paint only the metric-matched fallback faces are named. Calculated with Lighthouse's own library on the 36 reports: `/` and `/tr` about 300 ms less on the lower level, `/en` and `/en/lab` nothing. On a further full page load the labels can stand in the fallback face for a moment.
- **No animation library on the pages.** framer-motion still did one thing, the fade when a page is left; that is a CSS transition now. It took some 6 KB of the first load and 19 KB after it.
- **Fewer files** (`turbopackChunking` in `next.config.mjs`): a page asked for 10 to 12 script files. Calculated: `/en/lab` goes under 2500 on the upper level too if its small files become one or two. What Turbopack makes of the setting shows only in a build; `scripts/quality/js-budget.mjs` limits files per page and the total.

**All scripts together** had grown from 176.6 to 194.5 KB on `/` (214.0 to 236.2 with the opening) while the first load shrank from 176.6 to 175.6. The 19 KB of animation features were the whole difference: before, they were inside the first load, then they came after it. Inside the first load the React core grew by 18 KB with Next 16, and our own code and libraries shrank by as much. The sum now has a limit in `e2e/helpers/first-view-requests.ts`: never above the older state again.

No effect is claimed here before the third speed run.

## 2026-12-23: why `/` stayed behind `/en` (YL-041)
- `/` and `/tr` loaded a second typeface file of about 20 KB for five Turkish letters (ğ Ğ ş Ş İ). It is cut to the letters of Turkish and Polish:
  5.2 KB, with the same outlines, widths and metrics. In a local look `/` then stood level with `/en`. `/tr` keeps the round trip of its redirect.
- What is left in the first load is about 157 KB of scripts: React 72 KB, Next about 66 KB, our own code about 20 KB. One round trip less
  on `/` and `/en` needs about 24 KB less, more than all of our own code.
- `ProjectCard.tsx` was used by no page. It is removed, and framer-motion with it.
- Tried and taken out again: running or fetching the scripts after the paint (`docs/operations/speed-comparison.md`).

## 2026-12-24: which figure counts (YL-041)
The question left open in "Tur 5" is decided. The largest paint on the phone is judged with the line really slowed down ("applied") and with
the calculation over HTTP/2 ("http2"), both at most 2500 ms, the limit as before. The calculation over HTTP/1.1 ("modelled"), which most
tables of this page show, is still measured and shown beside them and decides nothing. It holds for the home page, `/contact` and the product list; the
first view of `/contact` is not measured by that workflow and needs a run of its own.
The reason and what turns a run red: `docs/operations/speed-comparison.md`, "Which measurement counts". No older figure on this page was changed.
