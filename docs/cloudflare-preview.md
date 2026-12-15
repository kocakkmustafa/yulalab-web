# Cloudflare yerel önizleme (WEB-184)

Hesapsız hazırlık: OpenNext (`@opennextjs/cloudflare` 1.21.0, MIT) ile Worker paketi üretilir, `wrangler dev` (4.173.1, MIT OR Apache-2.0) yerel kipte çalıştırır. Netlify yolu değişmez (`netlify.toml`, `next.config.mjs`, `pnpm build` aynı). Hesap, `wrangler login`, `deploy`, `account_id`, Hyperdrive kimliği YOK.

## Dosyalar
- `wrangler.jsonc`: Worker `.open-next/worker.js`, varlıklar `.open-next/assets`. `run_worker_first` yalnız `/api/*` ve `data-request/verify` (TR öneksiz + `/*/`). `html_handling` ve `not_found_handling` `"none"` (OpenNext, `run_worker_first` açıkken bunu ister). Üç Lab demo bayrağı `vars`ta `"1"` (sır değil). `compatibility_date` sabit.
- `open-next.config.ts`: `defineCloudflareConfig()` varsayılanı; artımlı önbellek, etiket önbelleği ve kuyruk `dummy` (R2/KV/D1 bağlaması yok, hesap kaynağı istemez).
- `.gitignore`: `.open-next/`, `.wrangler/`.
- `scripts/cloudflare-preview-measure.mjs`: yerel önizlemeyi ölçer, JSON yazar.

## Yerel komutlar
```bash
# derleme (ağır iş; ortak kilitle). Bayraklar derleme anında gömülür (next.config.mjs).
LIFEOS_DEMO_ENABLED=1 OSTINATO_DEMO_ENABLED=1 BRAAVOLABS_DEMO_ENABLED=1 \
  holding/bin/agir-is-kilidi calistir -- pnpm exec opennextjs-cloudflare build
# _headers ve _redirects (betik WEB-185'in, değişmez) önizleme varlıklarına
node scripts/cloudflare-static-config.mjs --out .open-next/assets
# yerel kip, port 3300-3399
pnpm exec wrangler dev --local --port 3351
# ölçüm
node scripts/cloudflare-preview-measure.mjs http://localhost:3351 <cikti.json>
```
`opennextjs-cloudflare build` içeride `pnpm build` koşar. Üretilen `.open-next/` ve `.wrangler/` git dışıdır.

## Hyperdrive (yalnız belge; bağlama dosyada YOK)
Worker'a yalnız `intake` ve `mail` rolleri bağlanır (`YULA_INTAKE_DATABASE_URL`, `YULA_MAIL_DATABASE_URL` karşılığı). `purge` ve `count` Worker'a bağlanmaz. Hyperdrive kimlikleri hesap açılınca YENİ-17'de eklenir; uydurma kimlik konmaz. Yerelde veritabanı yoktur; `/api/*` uçları bu önizlemede ölçülmez.

## Kalan hesaplı adımlar (YENİ-17)
- Cloudflare hesabı, `wrangler login`, `account_id`, Worker adı ve alan adı.
- Hyperdrive yapılandırmaları (`intake`, `mail`) ve bağlamaları.
- Artımlı önbellek için hesap kaynağı kararı (R2/KV); ISR WEB-180-F'de kalkar, F sonrası yeniden ölçüm.
- Önizleme dağıtımı ve canlıyla gerçek başlık eşliği.
- Bayrakların derleme ortamında verilmesi (`vars` yalnız çalışma zamanıdır; `next.config.mjs` derlemede gömer).

## Ölçüm notları
Sonuç JSON'u PR'da özetlenir. Bilinen sınır: Cloudflare `_headers` yalnız statik varlık yanıtlarına uygulanır; Worker'ın ürettiği sayfalara uygulanmayabilir. Ölçüm bunu açıkça gösterir (`guvenlik_basliklari`). `/tr` takma adı `_redirects` çıktısında yoktur, bugün yalnız middleware çözer (`tr_takma_adi`).
