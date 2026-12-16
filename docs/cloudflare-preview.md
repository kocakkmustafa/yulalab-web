# Cloudflare yerel önizleme (WEB-184)

Hesapsız hazırlık: OpenNext (`@opennextjs/cloudflare` 1.21.0, MIT) ile Worker paketi üretilir, `wrangler dev` (4.173.1, MIT OR Apache-2.0) yerel kipte çalıştırır. Netlify yolu değişmez (`netlify.toml`, `next.config.mjs`, `pnpm build` aynı). Hesap, `wrangler login`, `deploy`, `account_id`, Hyperdrive kimliği YOK.

## Dosyalar
- `wrangler.jsonc`: Worker `.open-next/worker.js`, varlıklar `.open-next/assets`. YENİ-17 statik diller (2026-12-16): `run_worker_first` YOK, `html_handling` `"auto-trailing-slash"`, `not_found_handling` `"none"`: her yol önce varlık klasörüne bakar, eşleşme yoksa Worker çalışır (OpenNext, `run_worker_first` açıkken `html_handling` `"none"` ister; bkz. aşağıda "Static locale pages"). Üç Lab demo bayrağı `vars`ta `"1"` (sır değil). `compatibility_date` sabit.
- `open-next.config.ts` (YENİ-17 fix round): `incrementalCache: staticAssetsIncrementalCache` (`@opennextjs/cloudflare/overrides/incremental-cache/static-assets-incremental-cache`) ve `enableCacheInterception: true`. Salt-okunur depo, Workers Static Assets içinden okur; ücretsiz, bağlama yok, hesap kaynağı yok. Sitede ISR yok, salt-okunur yeter. Etiket önbelleği ve kuyruk `dummy`. Önbellek dosyaları (`.open-next/cache`, 454 dosya) `.open-next/assets/cdn-cgi/_next_cache` altına `opennextjs-cloudflare populateCache` / `preview` / `deploy` sırasında kopyalanır; `cf:build` ve düz `wrangler dev` bunu YAPMAZ.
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
YENİ-17: the first two steps and the `_headers` step are one command, `pnpm cf:build` (adds the noindex switches); `pnpm cf:preview` is the local run (`opennextjs-cloudflare preview -- --local --port 3351`: it fills the static-assets cache, then runs `wrangler dev --local`; plain `wrangler dev` would serve without the cache and render every page in the Worker). `opennextjs-cloudflare build` içeride `pnpm build` koşar. Üretilen `.open-next/` ve `.wrangler/` git dışıdır.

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
| Deploy command | `npx wrangler deploy` (the default; do not change, and add no `--config`, `--autoconfig=false` or `--dry-run`: any of them turns the hand-off off, see below) |
| Builds for non-production branches | off (untick "Enable Preview Builds") |
| Node / pnpm | Leave Node at the default (24.22.1; repo `engines` is `>=20.18.1`). The build image can pick Node from a `.nvmrc` file, a `.node-version` file or the `NODE_VERSION` build variable (build-image page, read 2026-12-16); this repo has none of the files, so the default applies. The page lists 22.23.4 and 24.22.1 as preinstalled and says "All versions are available for override"; whether 26.9.0 really installs on the builder is NOT verified. Netlify uses Node 26.9.0 and the local proof ran on 26.9.0; Node 24 and the Cloudflare builder were NOT verified. If the first build fails on Node, set `NODE_VERSION`. pnpm is taken from `packageManager` (`pnpm@10.33.0`, exact version; docs say it wins over `PNPM_VERSION`). |

Build variables and secrets (build time; they are not visible to the Worker at runtime):
- `LIFEOS_DEMO_ENABLED=1`, `OSTINATO_DEMO_ENABLED=1`, `BRAAVOLABS_DEMO_ENABLED=1` (not secret; `next.config.mjs` embeds them at build).
- `NEXT_PUBLIC_SITE_URL`: leave UNSET. Read at build time by `src/lib/site-origin.ts` and `src/app/robots.ts`: unset gives `https://yulalab.com` for canonical links, sitemap, robots `sitemap`/`host` and structured data. So the preview's canonical links point at the live address. That is acceptable for a noindex preview, and the workers.dev address is not known before the first deploy. Setting it to the preview address would also make `/api/events`, `/api/leads` and `/api/data-request` accept that origin; not needed while forms are closed.
- Nothing else is read at build time that this preview needs.

Runtime variables and secrets: none. The three flags are also in `vars` of `wrangler.jsonc` (not secret). `LEADS_ENABLED` is unset and no database is bound, so forms stay closed.

Not indexable: `YULA_PREVIEW_NOINDEX=1` (set only inside `cf:build`) makes `next.config.mjs` add `X-Robots-Tag: noindex, nofollow` to every response the Worker renders (pages, API, 404); `--preview` adds the same rule to `_headers` for static assets and `_redirects` answers. Both are off in `pnpm build` and on Netlify (unset flag; and `next.config.mjs` ignores the flag whenever `NETLIFY` is set, so a mistake in the Netlify panel cannot de-index the live site; `tests/cloudflare-preview-guards.test.ts` pins this: the switch appears in `cf:build` only).

`wrangler.jsonc`: `workers_dev: true` (the preview needs its `*.workers.dev` address; it is also the default without routes) and `preview_urls: false` (Version URLs follow `workers_dev` when unset, and they are public; one address is enough, and no branch builds are on). No `routes`, custom domain or zone: the live address cannot be reached from this configuration (pinned by the same test file). The `workers.dev` address is public; to require sign-in use Cloudflare Access (not set up).

Free plan limits (limits-and-pricing page, read 2026-12-16): 3,000 build minutes per month, 1 concurrent build, 20-minute build timeout. Runtime: 10 ms CPU time per HTTP request on Free (workers/platform/limits page, read 2026-12-16); see "Serving model" below. Measured here: full `pnpm cf:build` took about 9 min 45 s (first run) and about 6 min 30 s (second run) on a machine with load average 70 to 130; the Cloudflare builder's own speed is NOT verified.

Serving model and the CPU limit (fix round, 2026-12-16): without a cache the Worker would render every page on every request (the earlier build used the `dummy` cache: `x-nextjs-cache: MISS`; the 454 prerender files stayed in `.open-next/cache` and were NOT uploaded). The Free plan allows 10 ms CPU time per HTTP request (https://developers.cloudflare.com/workers/platform/limits/, read 2026-12-16), and a full Next render may exceed it. The static-assets cache with interception answers prerendered pages from the cache before Next renders them: locally `x-opennext-cache: HIT`, `x-nextjs-prerender: 1`, about 8 ms wall time per page (was 90 to 290 ms). Whether this fits the 10 ms CPU limit on Cloudflare is NOT verified (local `wrangler dev` does not enforce it). `robots.txt` and `sitemap.xml` are prerendered too and come from the cache (HIT, measured by the review); API routes and the 404 page still run in the Worker. After the first deploy read `/`, `/en` and `/en/projects/lifeos` several times and check two things: (1) every answer carries `x-opennext-cache: HIT` (an answer with `x-nextjs-cache: MISS` or without `x-opennext-cache` means the cache was NOT populated and every page renders per request: this happens silently, with no error, when the deploy command gets `--config`, `--dry-run` or `--autoconfig=false`, when `OPEN_NEXT_DEPLOY` is set, or when preview builds run `wrangler versions upload`; so keep the default deploy command, keep "Enable Preview Builds" off and enter the three demo build variables); (2) error 1102 or "exceeded resource limits" means the CPU limit is hit.

Static locale pages (YENİ-17 follow-up, founder decision 2026-12-16): the panel showed a median of about 33 ms CPU per request; the cause measured locally is the first request of each new isolate (lazy init of the Next middleware bundle, about 27-110 ms), while a warm cache HIT costs about 5 ms (`scratch` measurement note, not in this repo). So `cf:build` step 2 now also runs `--static-pages .next/server/app`: it copies the prerendered HTML of the 13 prefixed locales (`/en`, `/de/projects/lifeos`, ...) into `.open-next/assets`, and Workers Static Assets serves them without invoking the Worker (static asset requests are free and use no Worker CPU). Not copied, so still answered by the Worker: Turkish and `/` (language negotiation and the `NEXT_LOCALE` cookie stay as they were), `/api/*`, the capability pages (`data-request/verify`, `motion/consent`), the links alias, every path a `_redirects` rule covers, pages whose prerender `.meta` is not a plain 200 (build-time redirect: `/<locale>/studio` 307 to `/<locale>/contact`), unknown paths and 404s. The script refuses to overwrite an existing asset and fails the build when a locale's home page is missing. Measured locally (`pnpm cf:build`, `pnpm cf:preview`): 403 pages copied (13 x 31). Differences on copied pages, accepted: no `Set-Cookie: NEXT_LOCALE` from the server (the language switcher still sets the cookie in the browser through next-intl's router), no `Link` hreflang header (the HTML keeps the `<link rel="alternate">` tags), no `x-opennext-cache`, `Cache-Control: public, max-age=0, must-revalidate` with an ETag instead of `s-maxage`, `/en/` answers 307 (was 308), a POST to a copied page answers 405 (forms submit with JavaScript to `/api/*`; their button is disabled without JavaScript), and no RSC soft navigation: a client fetch of a copied page gets HTML and Next falls back to a full page load. Security headers, CSP, CORP and the preview noindex come from `_headers` on copied pages, generated from `next.config.mjs` as before. Netlify is unaffected: it runs `pnpm build`, never `cf:build`, and reads neither `wrangler.jsonc` nor `.open-next/`.

How deploy works here: `npx wrangler deploy` detects OpenNext (`next.config.*`, `open-next.config.ts`, installed `@opennextjs/cloudflare`; wrangler 4.173.1 `maybeDelegateToOpenNextDeployCommand`) and runs `opennextjs-cloudflare deploy`. That command does NOT build; it populates the cache (copies it into the assets folder) and then runs `wrangler deploy`. So `pnpm cf:build` must run first, as the build command does. (The OpenNext guide's own script is `opennextjs-cloudflare build && opennextjs-cloudflare deploy`; the deploy step alone does not build.) Delegation was read in the installed code, not run (no deploy allowed).

Worker size (measured with `wrangler deploy --dry-run`, no account, with the static-assets cache): Total Upload 13,324 KiB (13.0 MiB) uncompressed, 2,826 KiB (2.76 MiB) gzip. The cache files are static assets, not part of the Worker bundle. Which number counts: the limits page says only the uncompressed bundle counts (64 MiB on Free), so 13.0 MiB is the relevant figure. The limits page says: Worker size 64 MiB uncompressed on Free and Paid, "no compressed size limit", gzip shown for reference only. The older 3 MiB compressed free-plan figure is not on that page. If that old limit still applied, the gzip bundle (2.76 MiB) fits by only about 245 KiB; the first deploy would show it.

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
- https://developers.cloudflare.com/workers/framework-guides/web-apps/opennext/ (`NEXT_PUBLIC_*` must be build variables; the guide's deploy script is `opennextjs-cloudflare build && opennextjs-cloudflare deploy`, the deploy step alone does not build; this repo uses the default `npx wrangler deploy` after `cf:build`, not verified in a panel)

## Kalan hesaplı adımlar (YENİ-17)
Ready (repo side, 2026-12-16): `cf:build` / `cf:preview` scripts, noindex switch, explicit `workers_dev` / `preview_urls`, guard tests, Worker built and served locally (see "Ölçüm notları"), panel values above.
Needs the panel (founder with Master): create the Worker `yulalab-web-preview` from the repository, enter the values above, create the `cloudflare-preview` branch, first build; then read the first preview by hand. Not verified until then: Node version on the builder, build time there, Worker upload size acceptance.
Waits for a database: Hyperdrive configurations (`intake`, `mail`) and bindings, `LEADS_ENABLED`, forms and `/api/*` behaviour on the preview.
Open, right after the first deploy: whether prerendered pages fit the Free plan's 10 ms CPU limit when served from the static-assets cache (error 1102 / "exceeded resource limits" would show it; not verified, local mode does not enforce it). Waits for a decision: a writable incremental-cache resource (R2/KV) is NOT needed (the site has no ISR; the read-only static-assets cache is enough).
Real header parity with the live site on a deployed preview: not measured (local only).

## Ölçüm notları
Local measurement 2026-12-16 on `main` `6a62d54c` (full static output, WEB-180-F, included): `scripts/cloudflare-preview-measure.mjs` 32 of 33 checks pass; the one miss is `/data-request/verify`, whose own CSP and `Referrer-Policy` differ from the generic rule by design (route-owned headers). What changed against the notes above: (1) HTML pages are NOT in `.open-next/assets` (566 files, no `.html`); with the first build (`dummy` cache) the Worker rendered every page per request (`x-nextjs-cache: MISS`; the 454 prerender files were not shipped); after the fix round (static-assets cache, `cf:preview` via `opennextjs-cloudflare preview`) pages come from the cache (`x-opennext-cache: HIT`, `x-nextjs-prerender: 1`, 454 files under `assets/cdn-cgi/_next_cache`, about 8 ms each locally). Either way `_headers` never reaches pages; (2) yet the Worker response already carries the security headers from `next.config.mjs` (HSTS, CSP, frame, nosniff, permissions), so the note below about `_headers` not reaching Worker pages did not cause missing security headers locally; (3) noindex therefore needs `next.config.mjs` (flag `YULA_PREVIEW_NOINDEX`), the `_headers` rule alone left every page without it (measured on the first build); (4) `/api/health` answers 200 `{"ok":true,"sha":null}` without a database; `/api/leads` GET answers 405; (5) `/en/projects/burunfarki/` (trailing slash) answers 308 to the slash-less path, from the Worker, without `X-Robots-Tag`; `/tr` (middleware 307) also has none; both are redirects, not pages.
Sonuç JSON'u PR'da özetlenir. Bilinen sınır: Cloudflare `_headers` yalnız statik varlık yanıtlarına uygulanır; Worker'ın ürettiği sayfalara uygulanmayabilir. Ölçüm bunu açıkça gösterir (`guvenlik_basliklari`). `/tr` takma adı `_redirects` çıktısında yoktur, bugün yalnız middleware çözer (`tr_takma_adi`).
