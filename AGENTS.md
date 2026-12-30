# AGENTS.md — yulalab.com (yulalab-web)

Bu dosya Codex ve diğer kod ajanları içindir. Kısa tutulur; ayrıntı `CLAUDE.md` içindedir; plan ve kapsam bu depo dışında tutulur. Eski `BITIRME-PROGRAMI.md` ve `DEFTER.md` kanonik değildir. Çelişkide `CLAUDE.md` doğrudur.

## Yığın
- Next.js 16 (App Router) · React 19 · TypeScript · Tailwind 4 · next-intl 4 · three/@react-three/fiber (3D sahne) · Lenis
- Paket yöneticisi pnpm 10.33; Node 26.9 (`netlify.toml`). Kurulum: `pnpm install --frozen-lockfile`
- CI'ın koştuğu komutlar: `pnpm lint` · `pnpm typecheck` · `pnpm test --exclude tests/home-page-claim-gate.test.tsx --exclude tests/content-locale-wiring.test.tsx --exclude tests/experience-locale-content.test.tsx --exclude tests/page-revalidate.test.tsx` (vitest; bu dört dosya 3B kipinde koşar) · `pnpm verify:claims:local` · `pnpm verify:claims` · `pnpm verify:links --no-live` · `pnpm build` · `pnpm verify:render-mode` · `pnpm exec playwright test --project=production --grep-invert @hardware-webgl`
- CI iki kipte koşar: **üretim kipi** (zorunlu iş; `NEXT_PUBLIC_W8_EXPERIENCE` kapalı derleme, Playwright projesi `production`, yayın kapısı) ve **3D deneyim regresyon kipi** (ayrı işler: `w8-regression` 10 paralel shard + `w8-regression-gate`, birim testleri `w8-unit`; `NEXT_PUBLIC_W8_EXPERIENCE=1` derleme, proje `w8-regression`; kapı hepsinin yeşil olmasını da ister). Bayrak yalnız `1` ile açılır, varsayılan kapalı. Yerelde kipe uygun derleme yap: `pnpm build` (üretim) ya da `NEXT_PUBLIC_W8_EXPERIENCE=1 pnpm build` (regresyon); proje ve derleme eşleşmezse testler kırılır.
- Yerel komutlar, iki kip. Üretim kipi: `pnpm test --exclude tests/home-page-claim-gate.test.tsx --exclude tests/content-locale-wiring.test.tsx --exclude tests/experience-locale-content.test.tsx --exclude tests/page-revalidate.test.tsx` · `pnpm build` (bayrak tanımsız) · `pnpm exec playwright test --project=production --grep-invert @hardware-webgl`. 3B kipi: `NEXT_PUBLIC_W8_EXPERIENCE=1 pnpm build` · `NEXT_PUBLIC_W8_EXPERIENCE=1 pnpm exec vitest run` + aynı dört dosya · `pnpm exec playwright test --project=w8-regression --grep-invert @hardware-webgl`. Bayrak kapalı derlemede yalın `pnpm test` bu dört dosyadaki 27 testi kırar; `pnpm test:e2e` proje seçmeden iki kipi tek derlemeye karşı koşar, bu yüzden her zaman `--project` ver.
- Belgeler kodla karşılaştırılır: `node scripts/ops/doc-check.mjs` (CI'da `tests/doc-check.test.ts`). Bir ayar, adres, zamanlayıcı, sınır ya da dosya adı değişince belgeyi de aynı değişiklikte düzelt; bilinçli istisna gerekçesiyle `scripts/ops/doc-check-list.mjs` içindedir. Olay kartları: `docs/operations/cards/README.md`.
- `@hardware-webgl` etiketli E2E testleri GPU ister; CI'da koşmaz, deploy öncesi yerelde ayrı kapı olarak koşulur (`.github/ci/README.md`).

## Kurallar
- **Minimal diff:** yalnız istenen dosyalara dokun; biçimlendirme ya da yeniden adlandırma turu yapma.
- Yerelleştirme: 14 dil (varsayılan `tr`, ayrıca `en`, `ar`, `de`, `es-419`, `fr`, `hi`, `id`, `it`, `ja`, `ko`, `pl`, `pt-BR`, `zh-Hans`). Arayüz metinleri `messages/<dil>.json`, içerik metinleri `messages/content-<dil>.json` (`tr` ve `en` dışındaki 12 dil). Yeni anahtarı tüm dillere ekle; kontrol `pnpm verify:translations` (`pnpm build` içinde de koşar).
- Testler: birim testler `tests/**/*.test.ts(x)` (vitest), E2E `e2e/` (Playwright). Yeni davranışa test ekle; mevcut testi silme ya da atlatma. Yerel E2E için önce `pnpm build`.
- Kaynak makbuzu: `src/app` ya da taban listesindeki bir dosyayı değiştirirsen makbuz parçaları (`.github/ci/reviewed/`, `refresh-pins.py --receipts --note …`) ve ağaç pini (`.github/ci/tree-pin.txt`, `refresh-pins.py`) yenilenir (`.github/ci/README.md`); `python3 -I .github/ci/verify-published-source.py` temiz olmalı.
- Bitirmeden: lint, typecheck ve test temiz olmalı; çıktının son 5 satırını rapora koy.
- Chrome DevTools MCP yalnız performans işinde kullanılır; tam Lighthouse ölçümü `npx lighthouse` ile yapılır.

## Dokunulmaz
- **Eski barındırıcı (Netlify):** `netlify.toml` ve `.github/netlify/` ona aittir. 2026-12-29'dan beri siteyi sunmaz ve derleme yapmaz; `main`'e birleşim hiçbir şey yayınlamaz. Üretim Cloudflare'dedir ve yalnız sahibinin kararıyla elle dağıtılır.
- **`[skip netlify]` kuralı:** başlık kapısı (`.github/ci/deploy-title-gate.py`) istediği sürece PR başlığı ve commit mesajı `[skip netlify]` taşır; hiçbir commit satırı `release:` ile başlamaz. Bu kuralı kendi başına değiştirme.
- Sır dosyaları (`.env*`, anahtarlar) yalnız açık talimatla; çapraz-iddia yüzeyi (ürün metrikleri, mağaza rozetleri) kaynak ürün değişmeden elle güncellenmez.
- **Hepsi:** Burun Farkı ve Iron Bank depolarına ve belgelerine dokunma.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
