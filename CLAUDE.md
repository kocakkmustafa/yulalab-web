# CLAUDE.md — yulalab.com (Next.js 15)

Yula Lab şemsiye/vitrin sitesi — LifeOS, Braavolabs, Ostinato ve dört yakında ürününü (Gravita, Lissom, JabLab, Choreia) sergiler. 14 dilli (next-intl); sayfalar ISR (proje, lab ve işletim sistemi sayfaları 900 sn; ana sayfa ve şeffaflık 3600 sn revalidate), API ve doğrulama sayfası dinamik Node rotalarıdır (statik üretim değil). Plan, kapsam ve durum bu depo dışında tutulur; `docs/arsiv/BITIRME-PROGRAMI.md` ve `docs/arsiv/DEFTER.md` (2026-07/10, Vercel dönemi) eskidir ve kanonik değildir; arşive alındı.

## Komutlar
```bash
pnpm install --frozen-lockfile
pnpm dev           # next dev, http://localhost:3000 (--turbopack varyantı: pnpm dev:turbo); `.claude/launch.json` 3300'de açar
pnpm lint && pnpm typecheck
pnpm build         # üretim build'i — push öncesi yeşil olmalı
```
Paket yöneticisi pnpm 10.33; Node 26.9 (`netlify.toml`). Tam komut listesi: `AGENTS.md`.

## Deploy — DİKKAT
- **Sağlayıcı Netlify, prod dalı = `main`** → main'e giren her commit Netlify build'i başlatır ve kredi harcar. Kural: main'e her birleşim `[skip netlify]` ya da `release:` taşır; üretim yayını yalnız açık bir yayın kararıyla, `release:` önekli commit ya da etiketiyle yapılır. Eski Vercel anlatımı tarihseldir.
- Yayından sonra canlı okuma: `python3 -I scripts/release/live-readback.py <out.json> [yerel-taban]` (aynı ağacın `next start` derlemesiyle sayfa sayfa karşılaştırır; varsayılan yerel taban `http://localhost:3345`, önce `pnpm exec next start -p 3345`).

## Bilinmesi gerekenler
- **Çapraz-iddia yüzeyi:** bu site diğer ürünlerin metrik/durumunu gösterir (mağaza rozetleri, ürün durumu). Kaynak ürün değişince burası bayatlar — etki kuralları depo dışındaki iç kayıttadır.
- Tasarım kaynağına erişim yalnız `DesignSync` MCP ile (paylaşım linki 403 verir; `get_file` 256KiB'de keser).
