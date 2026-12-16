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
YENİ-17: the first two steps and the `_headers` step are one command, `pnpm cf:build` (adds the noindex switches); `pnpm cf:preview` is the local run. `opennextjs-cloudflare build` içeride `pnpm build` koşar. Üretilen `.open-next/` ve `.wrangler/` git dışıdır.

## Hyperdrive (yalnız belge; bağlama dosyada YOK)
Worker'a yalnız `intake` ve `mail` rolleri bağlanır (`YULA_INTAKE_DATABASE_URL`, `YULA_MAIL_DATABASE_URL` karşılığı). `purge` ve `count` Worker'a bağlanmaz. Hyperdrive kimlikleri hesap açılınca YENİ-17'de eklenir; uydurma kimlik konmaz. Yerelde veritabanı yoktur; `/api/*` uçları bu önizlemede ölçülmez.

## Workers Builds connection (YENİ-17)
Repository side is ready (2026-12-16). A person connects it in the Cloudflare panel (Workers & Pages > Create > Import a repository). Nothing here was deployed or connected by the repo lane; every panel value below is what to enter, not something that was verified in a panel.

One command for the build side: `pnpm cf:build` = `YULA_PREVIEW_NOINDEX=1 opennextjs-cloudflare build && node scripts/cloudflare-static-config.mjs --out .open-next/assets --preview` (fails if either step fails). Local run of the result: `pnpm cf:preview` (`wrangler dev --local`, port 3351). A local build needs the three demo flags in the environment (see "Yerel komutlar").

| Panel field | Value |
|---|---|
| Worker name | `yulalab-web-preview`. Must equal `name` in `wrangler.jsonc`, otherwise the build fails (docs: builds page). |
| Repository | `kocakkmustafa/yulalab-web` (the only repo the Cloudflare GitHub app can see) |
| Production branch (Settings > Build > Branch control) | `cloudflare-preview` (recommended, to be confirmed; see below) |
| Root directory | `/` |
| Build command | `pnpm cf:build` |
| Deploy command | `npx wrangler deploy` (the default; do not change) |
| Builds for non-production branches | off (untick "Enable Preview Builds") |
| Node / pnpm | Leave Node at the default (24.22.1; repo `engines` is `>=20.18.1`). pnpm is taken from `packageManager` (`pnpm@10.33.0`, exact version; docs say it wins over `PNPM_VERSION`). Netlify uses Node 26.9.0 and the local proof ran on 26.9.0; Node 24 and the Cloudflare builder were NOT verified. If the first build fails on Node, set build variable `NODE_VERSION` (whether 26.9.0 exists on the builder is NOT verified). |

Build variables and secrets (build time; they are not visible to the Worker at runtime):
- `LIFEOS_DEMO_ENABLED=1`, `OSTINATO_DEMO_ENABLED=1`, `BRAAVOLABS_DEMO_ENABLED=1` (not secret; `next.config.mjs` embeds them at build).
- `NEXT_PUBLIC_SITE_URL`: leave UNSET. Read at build time by `src/lib/site-origin.ts` and `src/app/robots.ts`: unset gives `https://yulalab.com` for canonical links, sitemap, robots `sitemap`/`host` and structured data. So the preview's canonical links point at the live address. That is acceptable for a noindex preview, and the workers.dev address is not known before the first deploy. Setting it to the preview address would also make `/api/events`, `/api/leads` and `/api/data-request` accept that origin; not needed while forms are closed.
- Nothing else is read at build time that this preview needs.

Runtime variables and secrets: none. The three flags are also in `vars` of `wrangler.jsonc` (not secret). `LEADS_ENABLED` is unset and no database is bound, so forms stay closed.

Not indexable: `YULA_PREVIEW_NOINDEX=1` (set only inside `cf:build`) makes `next.config.mjs` add `X-Robots-Tag: noindex, nofollow` to every response the Worker renders (pages, API, 404); `--preview` adds the same rule to `_headers` for static assets and `_redirects` answers. Both are off in `pnpm build` and on Netlify (unset flag; `tests/cloudflare-preview-guards.test.ts` pins this: the switch appears in `cf:build` only).

`wrangler.jsonc`: `workers_dev: true` (the preview needs its `*.workers.dev` address; it is also the default without routes) and `preview_urls: false` (Version URLs follow `workers_dev` when unset, and they are public; one address is enough, and no branch builds are on). No `routes`, custom domain or zone: the live address cannot be reached from this configuration (pinned by the same test file). The `workers.dev` address is public; to require sign-in use Cloudflare Access (not set up).

Free plan limits (limits-and-pricing page, read 2026-12-16): 3,000 build minutes per month, 1 concurrent build, 20-minute build timeout. Measured here: full `pnpm cf:build` took about 9 min 45 s (first run) and about 6 min 30 s (second run) on a machine with load average 70 to 130; the Cloudflare builder's own speed is NOT verified.

Worker size (measured with `wrangler deploy --dry-run`, no account): Total Upload 13,308 KiB (13.0 MiB) uncompressed, 2,827 KiB (2.76 MiB) gzip. The limits page says: Worker size 64 MiB uncompressed on Free and Paid, "no compressed size limit", gzip shown for reference only. The 3 MiB compressed free-plan limit seen elsewhere is not in that page. The Worker fits either way, but only by about 245 KiB against 3 MiB gzip; if the old limit applies, the first deploy would be the first place it shows.

Branch recommendation (recommended, to be confirmed):
1. `main` as production branch: a build and deploy on every merge. `main` gets ten or more merges on a busy day, so 10 builds of 6 to 10 minutes would use 60 to 100 of the 3,000 monthly minutes per day, and with 1 concurrent build they queue. It also deploys without a decision, which the founder does not want. No commit-message switch like `[skip netlify]` was found for Workers Builds (not covered by the configuration and branch-control pages; not verified that none exists).
2. Dedicated `cloudflare-preview` branch moved forward by hand when a preview is wanted: one build per wish, no queue, no surprise deploys, minutes are predictable. Cost: someone must move the branch (`git push origin <commit>:cloudflare-preview`).
Recommendation: option 2.

Turn it off again: Workers & Pages > the Worker > Settings > Builds > Disconnect (docs: builds page); to remove the address too, delete the Worker. Uninstalling the GitHub app also stops builds.

The first preview will NOT show: forms and data requests (no database, `LEADS_ENABLED` unset), mail, Hyperdrive-backed API behaviour. `/api/health` answers `{"ok":true,"sha":null}`.

Documentation read on 2026-12-16:
- https://developers.cloudflare.com/workers/ci-cd/builds/ (name match, disconnect)
- https://developers.cloudflare.com/workers/ci-cd/builds/configuration/ (default deploy command, root directory, build vs runtime variables; no commit-message skip described)
- https://developers.cloudflare.com/workers/ci-cd/builds/build-branches/ (production branch, "Enable Preview Builds")
- https://developers.cloudflare.com/workers/ci-cd/builds/build-image/ (Node 24.22.1 and pnpm 9.10.0 defaults, `NODE_VERSION`, `PNPM_VERSION`, `packageManager`)
- https://developers.cloudflare.com/workers/ci-cd/builds/limits-and-pricing/ (build minutes, concurrency, timeout)
- https://developers.cloudflare.com/workers/platform/limits/ (Worker size)
- https://developers.cloudflare.com/workers/configuration/previews/ (Version URLs, `preview_urls`, `workers_dev`, Access)
- https://developers.cloudflare.com/workers/framework-guides/web-apps/opennext/ (`NEXT_PUBLIC_*` must be build variables; the guide's deploy script is `opennextjs-cloudflare deploy`, which builds first; this repo uses the default `npx wrangler deploy` after `cf:build`, not verified in a panel)

## Kalan hesaplı adımlar (YENİ-17)
Ready (repo side, 2026-12-16): `cf:build` / `cf:preview` scripts, noindex switch, explicit `workers_dev` / `preview_urls`, guard tests, Worker built and served locally (see "Ölçüm notları"), panel values above.
Needs the panel (founder with Master): create the Worker `yulalab-web-preview` from the repository, enter the values above, create the `cloudflare-preview` branch, first build; then read the first preview by hand. Not verified until then: Node version on the builder, build time there, Worker upload size acceptance.
Waits for a database: Hyperdrive configurations (`intake`, `mail`) and bindings, `LEADS_ENABLED`, forms and `/api/*` behaviour on the preview.
Waits for a decision: incremental-cache resource (R2/KV). Not needed for the first preview (pages are prerendered and shipped in the bundle, `dummy` caches worked locally); revisit if the preview shows stale or missing pages.
Real header parity with the live site on a deployed preview: not measured (local only).

## Ölçüm notları
Local measurement 2026-12-16 on `main` `6a62d54c` (full static output, WEB-180-F, included): `scripts/cloudflare-preview-measure.mjs` 32 of 33 checks pass; the one miss is `/data-request/verify`, whose own CSP and `Referrer-Policy` differ from the generic rule by design (route-owned headers). What changed against the notes above: (1) HTML pages are NOT in `.open-next/assets` (566 files, no `.html`); the Worker serves them from the prerendered cache shipped in the bundle (`x-nextjs-prerender: 1`, 454 cache files), so `_headers` never reaches pages; (2) yet the Worker response already carries the security headers from `next.config.mjs` (HSTS, CSP, frame, nosniff, permissions), so the note below about `_headers` not reaching Worker pages did not cause missing security headers locally; (3) noindex therefore needs `next.config.mjs` (flag `YULA_PREVIEW_NOINDEX`), the `_headers` rule alone left every page without it (measured on the first build); (4) `/api/health` answers 200 `{"ok":true,"sha":null}` without a database; `/api/leads` GET answers 405; (5) `/en/projects/burunfarki/` (trailing slash) answers 308 to the slash-less path, from the Worker, without `X-Robots-Tag`; `/tr` (middleware 307) also has none; both are redirects, not pages.
Sonuç JSON'u PR'da özetlenir. Bilinen sınır: Cloudflare `_headers` yalnız statik varlık yanıtlarına uygulanır; Worker'ın ürettiği sayfalara uygulanmayabilir. Ölçüm bunu açıkça gösterir (`guvenlik_basliklari`). `/tr` takma adı `_redirects` çıktısında yoktur, bugün yalnız middleware çözer (`tr_takma_adi`).
