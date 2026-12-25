# WEB-P0-02b — Header, footer ve mobil menü: rota eşleme tablosu

Kaynak: `src/components/layout/nav-config.ts`. Rota silinmedi, yeniden adlandırılmadı; yalnız etiket → mevcut rota eşlemesi var. `tests/header-footer-routes.test.ts` tüm `src/app/[locale]/**/page.tsx` rotalarını bu kümeyle karşılaştırır.

## Giriş etiketi → rota

| Etiket (TR / EN) | Rota | Header (masaüstü) | Mobil menü | Footer | Neden |
|---|---|---|---|---|---|
| YULA Lab (marka) | `/` | evet | (panel başlığı) | evet | Marka "YULA Lab" kalır |
| Ürünler / Products | `/projects` | evet | öne çıkan | evet (ürün listesi + Projeler) | Üç temel girişten biri |
| Laboratuvar / Lab | `/notes` | evet | öne çıkan | evet (Notlar) | Üç temel girişten biri |
| Yaklaşımımız / Our approach | `/manifesto` | evet | ikincil | evet (Manifesto) | Ana ekranda yer tutmaz |
| İş Birliği / Collaboration | `/consulting` | evet | öne çıkan | evet (AI danışmanlığı) | Üç temel girişten biri; `/contact` mobil ikincil listede ve footer'da (CTA `/projects`'e gider) |
| Ana Sayfa | `/` | marka bağlantısı | ikincil | — | |
| İletişim | `/contact` | — | ikincil | evet | |
| Projeleri Keşfet (CTA) | `/projects` | evet | alt eylem | — | Mevcut e2e sözleşmesi (son eylem) korundu |
| Şeffaflık, Nasıl çalışıyoruz | `/transparency`, `/operating-system` | — | — | evet | Header sadeleşti; footer'dan erişilir. Vaka çalışmaları sayfaları kaldırıldı (WEB-034, 2026-12-03): `/case-studies` ve altındaki yollar her dilde `/lab`'a 307 verir; footer'da vaka girdisi yok |
| Kapılar / Gateways | `/start` | — (panel bağlantıları sabit) | — | evet (Şirket listesinin başı; `header.doors` etiketi) | WEB-UX-05g: yetim sayfa kalmasın |
| Stüdyo | `/studio` | — (kaldırıldı) | — | yalnız `STUDIO_ENABLED=true` | Anahtar yalnız footer'ı yönetir |
| Gizlilik, Kullanım Şartları, Destek, Erişilebilirlik | `/privacy`, `/terms`, `/support`, `/accessibility` | — | — | evet | |
| E-posta + X/Instagram | `mailto:support@yulalab.com`, `company.socials` | — | — | evet | Yalnız `company.ts`'teki gerçek kayıtlar; LinkedIn 404 olduğu için yok (DEFTER Y-004) |

Header'dan çıkarılanlar (Ana Sayfa metni, Manifesto adı, Şeffaflık, Stüdyo, İletişim) kaybolmadı: footer/mobil ikincil listede durur.

## Test istisnaları (beyaz liste, gerekçeli)

- `/[...rest]`: 404 yakalayıcı, hedef değil.
- `/page-not-found`: aynı 404 sayfasının derlemede her dil için bir kez hazırlanan hâli (YL-091); 404 döner, hedef değil.
- `/privacy/{braavolabs,burunfarki,lifeos,motion}`: `/privacy` merkezinden listelenir.
- `/delete-account/lifeos`: mağaza veri silme URL'si; `/support` bağlar.
- `/delete-account/motion`: **bilinen yetim** (mağaza veri silme URL'si, yalnız sitemap bağlar; testte `via: null` + `orphanReason`). Önceden de yetimdi, gerileme değil.
- `/projects/[slug]`: liste sayfası yeterli; ürünler footer'da ayrıca listelenir.

## Mağaza bağlantısı kararı

Footer'da mağaza (App Store/Google Play) bağlantısı YOK. Footer'ın hiçbir girdisi `public-registry` doğrulanmışlığına dayanmadığından mağaza rozeti eklenmedi; mağaza bağlantıları ürün sayfalarında kayıt (`public-registry.ts`) kurallarıyla gösterilmeye devam eder. Test (`never links an unverified store from the footer`) Footer/nav-config/sosyal kayıtlarında mağaza ana makinesi arar.

## Geri alma

`git revert` bu PR: `nav-config.ts` silinir, Header/Footer önceki 8 öğeli listeye döner; 14 dilde `header.{products,lab,approach,collaboration}` anahtarları artık kullanılmaz ama zararsızdır. Rotalar etkilenmez.

## Bilinen / UNKNOWN

- Mobil menü açıkken arka plan kaydırma kilidi yok (önceden de yoktu).
- Header CTA "Projeleri Keşfet" ile "Ürünler" aynı hedefe gider (e2e sözleşmesi için korundu; ürün kararı Project orchestration'da).
- 12 dilin header etiketleri (products, lab, approach, collaboration, mainNavigation) insan incelemesi görmedi.
- Footer e-posta bidi izolasyonu: `globals.css` kuralı `html[dir=rtl] a[href^=mailto:] { unicode-bidi: isolate }` zaten var; ek işaretleme yapılmadı.
