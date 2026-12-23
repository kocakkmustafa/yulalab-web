# Cloudflare statik `_headers` ve `_redirects` (WEB-179)

Statik varlık dağıtımında `next.config.mjs` `headers()` ve `redirects()` çalışmaz. Kaynak yine `next.config.mjs`tir; Cloudflare dosyaları ondan üretilir, elle kopya tutulmaz.

```bash
node scripts/cloudflare-static-config.mjs [--out <klasör>]   # varsayılan: dist/cloudflare/
```

- Çıktı `dist/cloudflare/` altına yazılır (git'te yok). `public/` ya da Netlify'ın yayımladığı klasöre KONMAZ: Netlify `_headers`/`_redirects` dosyalarını kendisi uygular ve bugünkü canlı davranış değişir.
- Betik `NODE_ENV=production` zorlar; CSP'ye dev-only `unsafe-eval` girmez.
- Eşlik testi: `tests/cloudflare-static-config.test.ts` (CI'da koşar). URL matrisinde Next ve Cloudflare tarafının başlık kümesi ile yönlendirme (hedef, kod) çifti aynı olmalıdır.

## Çeviri kuralları
- `:locale(tr|en|...)` değişmez sabitlerle genişletilir (regex Cloudflare'de yok).
- `/x/:path*` -> `/x` ve `/x/*`.
- CSP ve Referrer-Policy kuralındaki "şu yollar hariç" (negatif ileri bakış) Cloudflare'de yok: `/*` ile verilir, hariç yollarda `! Header` ile geri alınır (`!` yalnız önce uygulanan kuralların eklediğini siler). Workers Static Assets kuralları dosya sırasıyla DEĞİL, aynı yolun satırlarını birleştirip yolun bayt sırasıyla uygular (wrangler 4.173.1 `constructHeaders`, kurulu kodda okundu); `/*` hep ilk uygulanır, betik her hariç yolun ondan sonra sıralandığını denetler.
- CORP (WEB-236 / YENİ-32): `next.config.mjs` CORP'u tek negatif ileri bakışlı kaynakla her yola verir, durağan dosyalar hariç (`_next`, `_img`, `og`, `opengraph-image`, `brand`, `experience`, `.well-known`, `rss` (dil başına akışlar) önekleri; `icon.svg`, `apple-icon.svg`, `manifest.webmanifest`, `portfolio-registry.json`, `robots.txt`, `sitemap.xml`, `rss.xml`, `version.json`; `public/projects/<slug>/<dosya>`). Cloudflare'de `/*` + her istisnaya `! Cross-Origin-Resource-Policy` (`/projects/:slug/:file` yer tutucusu tek kesimdir). Öneksiz Türkçe sayfalar, sonda eğik çizgili ve büyük harfli biçimler de CORP alır. `public/` altına eklenen her dosya bir istisnaya girmeli; `tests/headers.test.ts` klasörü tarar.
- Yönlendirme kodu: kalıcı 308, geçici 307. Statik kurallar dinamiklerden önce.

## Desteklenmeyen alanlar
`headers()` ya da `redirects()` girdisinde `has`, `missing`, `locale: false` veya `basePath: false` varsa betik hata verip durur (iletide girdinin `source`u yazar): `_headers` ve `_redirects` bu koşulları ifade edemez, sessizce atlamak kuralı genişletirdi, yaklaşık çeviri de yapılmaz. Bugünkü `next.config.mjs` bunların hiçbirini kullanmaz. `--out` değersiz verilirse (son argüman ya da ardından `--` ile başlayan değer) betik kullanım iletisiyle 2 koduyla çıkar.

## Cloudflare sınırları (resmî belge, 2026-12-12)
`_headers`: en çok 100 kural, satır 2000 karakter. `_redirects`: 2000 statik + 100 dinamik, kural başına 1000 karakter; kodlar 301/302/303/307/308. Bugünkü çıktı (YL-039): `cf:build` ile 91 başlık kuralı (sabit yanıtların 5 kuralı ve noindex dahil; üretimde 90), 60 statik + 15 dinamik yönlendirme. Betik sınır aşılırsa hata verir; `--preview` eklemesi de sayılır (Cloudflare fazlasını sessizce atlar, en sondaki noindex kuralı kaybolurdu).

## Doğrulanmadı
- Sondaki eğik çizgi (`/x` ve `/x/`) yönlendirme eşleşmesinde Cloudflare belgesinde anlatılmıyor; yalnız başlık hariç yollarında iki biçim de yazıldı.
- Önizlemede canlıyla gerçek başlık eşliği ve demo sayfaları: hesap gerekir, YENİ-17'de ölçülür.

## Lab demo bayrakları
`LIFEOS_DEMO_ENABLED`, `OSTINATO_DEMO_ENABLED`, `BRAAVOLABS_DEMO_ENABLED` (üretimde üçü de `"1"`, sır değil; bugün `netlify.toml` `[context.production.environment]`). Cloudflare derleme ortamı dosyası henüz yok; YENİ-17'de wrangler `vars`a taşınacak. `next.config.mjs` bunları derleme anında gömer.
