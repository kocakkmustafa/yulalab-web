# WEB-051 · SBOM + lisans envanteri · 2026-12-04

Bu dosya, 2026-12-04 tarihli envanter raporunun depodaki kopyasıdır (bulgular aynı; iç çalışma satırları çıkarıldı, üç yerde "NOTICE dosyasında" atfı ve "linux ikilisi taranmadı" notu eklendi). Atıf gerektiren kalemler kök `NOTICE` dosyasında, üretim bağımlılıklarının tam listesi `SBOM-production.md` içindedir.

Rapor (kod yok). Bağımlılık ağacı `origin/main` ile aynı. `public/` taraması `origin/main` = **7ac7e4cf4f83e9ad875dccd5c6e41241abb4271f** üzerinde.

## Komutlar (kilitli, tek tek)
1. `agir-is-kilidi calistir -- pnpm licenses list --json --prod` (üretim bağımlılıkları)
2. `agir-is-kilidi calistir -- pnpm licenses list --json` (tümü: üretim + geliştirme)
3. Çıktılar aracın kendi çıktısından okundu (yeniden yönlendirme yok), `python3 -I` ile lisans grubuna göre sayıldı. syft yok, hiçbir şey kurulmadı.

Sınır: `pnpm licenses` yalnız **bu makinede kurulu** (darwin-arm64) paketleri görür; başka platformların isteğe bağlı ikilileri (linux/win sharp-libvips, swc, lightningcss) bu envanterde YOK. Netlify (linux) derlemesinde gelen ikili paketlerin lisansı bu taramayla doğrulanmadı (linux ikilisi taranmadı).

## Sayımlar (paket sürümü)
| Küme | Üretim (134) | Tümü (512) |
|---|---|---|
| MIT | 102 | 425 |
| Apache-2.0 | 16 | 35 |
| ISC | 8 | 18 |
| BSD-3-Clause | 4 | 6 |
| BSD-2-Clause | 0 | 9 |
| **Kabul listesi toplamı (MIT/Apache-2.0/BSD/ISC)** | **130** | **493** |
| Ek izinli (0BSD, CC0, Unlicense, BlueOak, MIT-0) | 0BSD 1 (tslib) | 0BSD 1 · CC0-1.0 2 · BlueOak-1.0.0 2 · MIT-0 2 |
| Bileşik "Apache-2.0 AND MIT" (ikisi de kabulde) | 1 | 1 |
| Listede olmayan | LGPL 1 · CC-BY 1 | LGPL 1 · CC-BY 1 · MPL-2.0 8 · Python-2.0 1 |
| Bilinmeyen/lisanssız | 0 | 0 |

## BULGU listesi
| # | Paket@sürüm | Lisans | Kapsam | Not |
|---|---|---|---|---|
| 1 | `@img/sharp-libvips-darwin-arm64@1.3.4` | **LGPL-3.0-or-later** | **üretim** (sharp'ın platforma özgü isteğe bağlı ikilisi) | Yalnız bu makinede kurulu; ayrı paket olarak çekilen ikili kütüphane (sharp Apache-2.0). Netlify/linux karşılığı bu taramada görünmez, doğrulanmadı. Atıf `NOTICE` dosyasında. |
| 2 | `caniuse-lite@1.0.30001810` | **CC-BY-4.0** | **üretim** | Veri lisansı, atıf şartlı; ek izinli listede yok. Atıf `NOTICE` dosyasında. |
| 3 | `axe-core@4.13.0`, `@axe-core/playwright@4.13.0` | MPL-2.0 | geliştirme | Yayına girmez. |
| 4 | `@edge-runtime/primitives@4.1.0`, `@edge-runtime/vm@3.2.0` | MPL-2.0 | geliştirme | Yayına girmez. |
| 5 | `lightningcss@1.32.0`, `@1.33.0`, `lightningcss-darwin-arm64@1.32.0`, `@1.33.0` | MPL-2.0 | geliştirme | Yayına girmez (derleme aracı). |
| 6 | `argparse@2.0.1` | Python-2.0 | geliştirme | Kabul listesi dışı (PSF türevi, izinli), yayına girmez. |

Kabul edilen bileşik: `@swc/core-darwin-arm64@1.15.33` "Apache-2.0 AND MIT" (üretim).
Ek izinli, ayrı liste: 0BSD `tslib` (üretim); CC0-1.0 `language-subtag-registry@0.3.23`, `mdn-data@2.27.1`; BlueOak-1.0.0 `lru-cache@11.5.2`, `minimatch@10.2.5`; MIT-0 `@csstools/color-helpers@6.1.1`, `@csstools/css-syntax-patches-for-csstree@1.1.8` (CC0/BlueOak/MIT-0 geliştirme).
GPL/AGPL/EUPL: **yok**. Bilinmeyen lisans: **yok**.

## `public/` yazı tipi ve görseller (117 dosya; origin/main)
Yazı tipleri (4 dosya) KAYITLI:
| Dosya | Kaynak | Lisans | Kayıt |
|---|---|---|---|
| `brand/og/og-latin.ttf` | Noto Sans 2.015 (Google Fonts `ofl/notosans`) | SIL OFL 1.1 | `public/brand/og/FONTS.md`, `OFL.txt` |
| `brand/og/og-ja.ttf` | Noto Sans JP 2.004 | SIL OFL 1.1 | aynı |
| `brand/og/og-ko.ttf` | Noto Sans KR 2.004 | SIL OFL 1.1 | aynı |
| `brand/og/og-zh-hans.ttf` | Noto Sans SC 2.004 | SIL OFL 1.1 | aynı |

FONTS.md: değiştirilmiş sürüm (ağırlık 800 sabit, alt küme), RFN "Source" kullanılmıyor. `og-ar.png`/`og-hi.png` Noto Arabic/Devanagari (OFL) ile önceden çizilmiş, font dosyası gönderilmiyor (FONTS.md'de kayıtlı).

**Kaynak belirsiz** (depoda kaynak/lisans kaydı yok):
- Ürün görselleri `public/projects/*` (99 dosya: braavolabs 26, lifeos 31, ostinato 14, choreia/gravita/jablab/lissom 6'şar, burunfarki 4): ikon, logo, og, ürün ekran görüntüsü (`preview-*`, `screenshot-*`), `burunfarki/hero.jpg`. Büyük olasılıkla Yula Lab'ın kendi ürün görselleri, ama kayıtla **doğrulanmadı**. `burunfarki` dizinine dokunulmadı (yalnız dosya adları listelendi).
- `public/brand/yulalab-banner.png`, `public/experience/stella-bg.webp`, `public/experience/values-screen.webp`: kayıt yok.
- `public/experience/yula-wordmark-sdf.bin`: `scripts/build-wordmark-sdf.py` ile `scripts/fonts/HankenGrotesk-latin-var.woff2`'dan üretilir; sitede Hanken Grotesk `next/font/google` ile gelir. `scripts/fonts/` içinde lisans/kaynak notu **yok** (Hanken Grotesk atfı artık `NOTICE` içinde; tam telif satırı doğrulanmadı).
- Kendi dosyaları (görsel/yazı tipi kaynağı yok): `icon.svg`, `apple-icon.svg`, `manifest.webmanifest`, `portfolio-registry.json`, `.well-known/security.txt`, `og-static.json`.

## Özet
Üretim 134 sürümün 130'u kabul listesinde, 1'i 0BSD, 1'i Apache-2.0 AND MIT; **2 BULGU (LGPL sharp-libvips, CC-BY caniuse-lite)**; geliştirmede 8 MPL-2.0 + 1 Python-2.0 (yayına girmez). GPL/bilinmeyen yok. Yazı tipleri OFL ve kayıtlı; ürün görselleri kayıtsız.
Doğrulamadım: linux isteğe bağlı ikililer, ürün görsellerinin gerçek sahibi, sharp ikilisinin Netlify'da hangi paketle geldiği.
