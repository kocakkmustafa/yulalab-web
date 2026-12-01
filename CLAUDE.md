# CLAUDE.md — yulalab.com (Next.js 15)

YULA Lab şemsiye/vitrin sitesi — LifeOS, Braavolabs, Ostinato ve dört yakında ürününü (Gravita, Lissom, JabLab, Choreia) sergiler; Burun Farkı kartı 2026-11-18'de kaldırıldı (yalnız gizlilik sayfası durur). 14 dilli (next-intl); sayfalar ISR (900 sn revalidate), API ve doğrulama sayfası dinamik Node rotalarıdır (statik üretim değil). Plan, kapsam ve durum vault'taki Yulalab proje ağacındadır (`Yula Lab/20 Şirketler/Yulalab/🧭 Proje Kılavuzu — Yulalab.md`); `BITIRME-PROGRAMI.md` ve `DEFTER.md` (2026-07/10, Vercel dönemi) eskidir, kanonik değildir (arşive alınacak: WEB-091). Vizyon/durum: `../VENTURE.md`.

## Komutlar
```bash
pnpm install --frozen-lockfile
pnpm dev           # next dev (--turbopack varyantı: pnpm dev:turbo)
pnpm lint && pnpm typecheck
pnpm build         # üretim build'i — push öncesi yeşil olmalı
```
Paket yöneticisi pnpm 10.33; Node 26.9 (`netlify.toml`). Tam komut listesi: `AGENTS.md`.

## Deploy — DİKKAT
- **Sağlayıcı Netlify, prod dalı = `main`** → main'e giren her commit Netlify build'i başlatır ve kredi harcar. Merge ve deploy için kurucu onayı gerekmez (K-01, K-47 ile kalktı); kural: her PR başlığı ve merge commit'i `[skip netlify]` taşır, üretime yayın yalnız `Yulalab Altyapı` kolunda, `Yulalab Yönetim`in görev emriyle yapılır (yayın kararı `Yulalab Orchestration`ın). Eski Vercel anlatımı tarihseldir.
- Yayından sonra canlı okuma: `python3 -I scripts/release/live-readback.py <out.json> [yerel-taban]` (aynı ağacın `next start` derlemesiyle sayfa sayfa karşılaştırır).
- (Karşıt örnek ekosistemde: burunfark-web'in prod dalı `develop` — iki kuralı karıştırma.)

## Bilinmesi gerekenler
- **Çapraz-iddia yüzeyi:** bu site diğer ürünlerin metrik/durumunu gösterir (BF doğruluk oranları, store rozetleri). Kaynak ürün değişince burası bayatlar — `holding/registry/connections.yaml` impact_rules'a bak.
- Tasarım kaynağına erişim yalnız `DesignSync` MCP ile (paylaşım linki 403 verir; `get_file` 256KiB'de keser).
