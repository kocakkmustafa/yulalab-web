# yulalab.com · Olay Müdahale Runbook'u ve İşletme El Kitabı

Durum: 2026-12-02 itibarıyla geçerli. Kapsam: Netlify kredi takibi, deploy kapısı ve yayın tetiği, yayın sonrası doğrulama, uptime alarmı, geri alma, `links.yulalab.com`, zamanlı işlevler ve iş akışları, form kotası, sır sızıntısı. Kurucu kartları §11'dedir (2026-12-02 masa başı tatbikat düzeltmeleri dahil).

**Bu belge `main`'dedir.** 2.0 yayını `main` üzerindeki aday committen yapılır ([`final-candidate.md`](final-candidate.md)); yayın ayrı bir daldan yapılmaz ve belge başka bir dala taşınmaz (YL-084, YL-099). Taşınma günü: [`cut-over.md`](cut-over.md).

**Cloudflare'deki site için olay kartları** (İngilizce, olay başına tek sayfa: site kapalı, posta takıldı, veritabanı yok, yanlış yayın, silme durdu, anahtar sızdı, yedek gerekli, alan adı/sertifika, harcama sınırı): [`cards/README.md`](cards/README.md). Aşağıdaki bölümler taşınmaya kadar eski sunucuyu anlatır.

2.0 kabul tablosu (on iki alan, satır satır kanıt): [`acceptance-2.0.md`](acceptance-2.0.md).

**Kural:** bu belgede sır DEĞERİ yoktur; yalnız sır ADLARI geçer. Doğrulanmayan her şey "(doğrulanmadı)" diye işaretlidir ve §9'da toplanır. Aylık deploy sayacı ve masa başı tatbikat kayıtları bu depoda tutulmaz; bunlar yönetim kayıt sisteminde (depo dışı) durur.

---

## 1. Hızlı başlangıç: neye bakıyorsun?

| Belirti | Git |
|---|---|
| yulalab.com 503 / `usage_exceeded` | §2 Kredi |
| Upptime issue'su açıldı (`🛑 … is down`) | §4 Uptime, sonra belirtiye göre §2/§5 |
| Sayfalar açılıyor, formlar ve `/api/health` `1103` diyor (Cloudflare) | [Harcama sınırı kartı](cards/spending-limit.md); sürüm geri alınmaz |
| Beklenmedik üretim derlemesi | §3 Deploy kapısı |
| Yayın yaptık, ilk 10 dakika | §3 "Yayından sonraki 10 dakika" |
| Yayın sonrası sayfa bozuk / mağaza adresi açılmıyor | §5 Geri alma |
| Yalnız `links.yulalab.com` kapalı | §5b Bağlantılar sitesi |
| Kredi tüketimi hızlı | §2 Tüketim hızı ve kaldıraçlar |
| Kurucuya ne söyleyeceğim / kurucu panelde ne yapacak | §11 Kurucu kartları |
| Form gönderen yok / mail gitmiyor / Netlify işlev günlüğünde `cron /api/mail: …` hata satırı | §6 Zamanlı işlevler |
| Kullanıcıda form 429 | §7 Form kotası |
| Bir sır görüldü ya da sızdı şüphesi | §8 Sır sızıntısı |

Roller (kişi adı yok): **Kurucu** (sır girer/değiştirir, para harcar, 2.0'ı halka açar, geri alınamaz silmeyi onaylar, Netlify panelinde çalışır) · **Yönetim** (kuyruk, görev emri, birleştirme, kredi ve deploy takibi) · **Orchestration** (`Yulalab Orchestration`: yayın, geri alma, kredi/kapanma ve gece kararları) · **Altyapı** (teşhis, PR, belge, yayın sonrası doğrulama) · **İçerik ekibi** = `Yulalab İçerik` kolu (kullanıcıya dönük metin; bu belgede "içerik ekibi" bu kolu gösterir, onu Yönetim görevlendirir). Kurucuya yazılan metin sade ve teknik terimsiz olur.

---

## 2. Netlify kredi takibi

**Bilinenler:** kredi tabanlı plan; yenileme her ayın **6'sı 11:00 TRT**, dönem 6'sından sonraki ayın 5'ine kadar. Üretim deploy'u başına **15 kredi** (Netlify kredi belgesi; bir önceki ölçüm ~12–15). Aylık toplam **300 kredi** (iç hesap; güncel plan sayfasından bu belge için yeniden okunmadı). Kredi bitince site `503 usage_exceeded` verir ve deploy atlanır; aynı hesaptaki `links.yulalab.com` da etkilenir.

**Önizleme/dal deploy'u kredisi ÇELİŞKİLİ iki kaynakta yazılı:** bir iç not "önizleme deploy'u da kredi harcar" der; Netlify kredi tablosundan alıntılanan başka bir not "branch deploy / deploy preview: 0 credits" der. Hangisinin doğru olduğu **doğrulanmadı**; README'ye göre PR'larda deploy preview açıktır. Çözüm: ilk önizlemeden önce ve sonra panelde kredi okunur. O zamana dek temkinli varsay (önizleme harcar).

**Bütçe:** üretim ≤ 6 deploy × 15 = **≤ 90 kredi/ay**; kalan pay önizleme, işlev çağrısı ve trafik içindir (kalem başına dağılım ölçülmedi).

**Rutin (haftalık, 2 dk):**
1. Netlify `billing/usage` sayfasında "Credits available" ve dönem içi tüketim okunur (kurucunun hesabı; salt-okur bakış; API belirteci kullanılmaz).
2. Yönetim kayıt sistemine tek satır yazılır: `YYYY-MM-DD · kredi X/300 · deploy sayacı n/6`.
3. **Eşikler** (toplam 300 varsayımıyla; toplam doğrulanmadı, §9 md.5):

   | Kalan kredi | Tüketilen (300 üzerinden) | Renk | Eylem |
   |---|---|---|---|
   | ≤ 100 | ≥ %67 | SARI | Önizleme ve dal deploy'u yeniden gözden geçirilir; **tüketim hızı hesabı** (aşağıda) yapılır |
   | 75 | %75 | SARI (KIRMIZI'ya 30 kredi) | Hız hesabı **o gün** yapılır; sonuç kötüyse kaldıraçlar ve kurucu karar sorusu (aşağıda) |
   | ≤ 45 | ≥ %85 | KIRMIZI | Üretim deploy'u yok, yönetime bildirilir |
   | < 15 | — | DUR | Deploy YAPILMAZ (aşılırsa site duraklar) |

   Sağlayıcı uyarısı (Netlify'ın kredi eşiği e-postası) kuruluysa kurucunun hesabına düşer; kurulu olup olmadığı **doğrulanmadı**. Bu yüzden haftalık okuma tek güvencedir; uyarı gelince (ya da kalan ≤ 100 iken) okuma **günlük** yapılır ve kurucu kartı §11-C kullanılır.

**Tüketim hızı ve "yenilemeden önce biter mi" hesabı (SARI ve altında, her okumada):**
- `günlük hız = (dönem başı kredi − kalan) ÷ dönemin geçen gün sayısı` · `kalan gün = kalan ÷ günlük hız` · `yenilemeye kalan gün` = bir sonraki 6'sına gün sayısı.
- **Kalan gün < yenilemeye kalan gün ise kapanma ÖNGÖRÜLÜR.** Örnek: 20'sinde %75 tüketilmişse (6'sından 20'sine 14 gün geçmiş → 225 kredi → günlük ≈16) kalan 75 ÷ 16 ≈ 4,7 gün; yenilemeye 17 gün var → ~12 gün kapalı kalınır. Bu hesap kayıt satırına yazılır: `… · hız g/gün · kalan gün n · yenilemeye m gün`.
- **Kalem kırılımı:** hız yüksekse panelde krediyi neyin harcadığı (üretim deploy'u mu, önizleme mi, işlev çağrısı mı, trafik mi) okunur ve kayda yazılır; kaldıraç buna göre seçilir (kalem kırılımının panelde görünürlüğü doğrulanmadı).
- **Kaldıraçlar, bu sırayla (para harcamaz):** (1) önizleme/dal deploy'unu kapatmak (panel ayarı; önizlemenin kredi harcadığı kesin değil, §9 md.4); (2) üretim yayınını dondurmak: yeni `release:` yok (§3); (3) canlıdaki 15 dk'lık `mail-drain`'i `main`'deki saatlik sürüme çekmek (küçük PR, Yönetim kararı). **Dikkat:** (3) bir kod değişikliğidir ve canlıya çıkması bir üretim yayınıdır (≈15 kredi); bu yüzden son sırada ve yalnız hesap bunu karşılıyorsa.
- **Kapanma öngörülüyorsa karar noktası (kapanmadan ÖNCE):** Yulalab Orchestration kurucuya tek sade soru gönderir: "Kredi ayın şu gününe kadar yetmeyecek görünüyor. Yenilemeyi bekleyip siteyi o güne kadar kapalı mı bırakalım, yoksa kredi satın almaya mı karar veriyorsunuz?" Varsayılan, kurucu sözü gelene dek yenilemeyi beklemektir; kredi satın almak kurucu kararıdır.

**Müdahale (503 + `usage_exceeded`):**
1. Doğrula (durum kodu VE gövde birlikte; `curl -sI` gövdeyi getirmez ve `usage_exceeded` gövdede gelir): `curl -s -o /tmp/yula-body.txt -w 'HTTP %{http_code}\n' https://yulalab.com/ ; head -c 300 /tmp/yula-body.txt`. Beklenen: `HTTP 503` ve gövdede `usage_exceeded`; ayrıca panelde kredi 0. (Başlıkları da görmek için `curl -s -D - -o /dev/null https://yulalab.com/` ek olarak kullanılabilir: `server: Netlify`.)
2. Yeni para harcanmaz (ücretli plan ve kredi satın alma kurucu kararıdır). Varsayılan yol yenilemeyi beklemektir.
3. Durum kayıt sistemine "kredi bekliyor · yenileme <tarih> 11:00 TRT" yazılır; Upptime issue'ları kasıtlı açık bırakılır.
4. **Yenileme günü (6'sı 11:00 TRT) akışı:**
   1. 11:10'da canlı ölçülür: `/`, `/privacy/lifeos`, `/support` ve §3'teki mağaza zorunlu adresleri (durum kodu + gövde). **Hepsi 200 ise deploy yapılmaz**, yalnız doğrulama (§3 "10 dakika" listesi) koşar. Netlify yenilemede son canlıyı kendiliğinden açabilir (doğrulanmadı).
   2. **200 değilse (hâlâ 503):** 30 dk beklenir (yenileme gecikebilir), sonra yeniden ölçülür.
   3. Hâlâ 503 ise kurucu kartı §11-C'deki "kredi ve proje durumu" okumasını yapar ve iki sayıyı iletir: kalan kredi, projenin durumu (yayında / duraklatıldı).
   4. Kredi yenilenmiş ama site hâlâ kapalıysa: panelde son başarılı yayın yeniden yayınlanır (kurucu kartı §11-B "Publish deploy"; Netlify belgesine göre krediyi harcamaz, yeni derleme yok; panelde ilk kullanımda doğrulanacak, §9 md.3). Bu sırada §3 ön koşulları aranmaz çünkü yeni üretim derlemesi başlamaz.
   5. Kredi yenilenmemişse ya da bu yol da işe yaramazsa: Yulalab Orchestration kurucuya sade karar sorusu gönderir (bekle / sağlayıcı desteği / kredi satın alma — son ikisi kurucu kararı) ve sağlayıcı desteğine kurucu yazar. Upptime issue'ları açık kalır.

---

## 3. Deploy kapısı ve aylık deploy bütçesi

**Mekanizma:** üretim derlemesi `netlify.toml` içindeki `[build] ignore = "sh .github/netlify/ignore-build.sh"` ile yalnız (a) taranan commit mesajında `release:` ile başlayan bir satır ya da (b) o commit'e işaret eden `release-*`/`release/*` etiketi varsa başlar; gerisi iptal edilir. **Etiket tek başına derleme başlatmaz:** betik yalnız bir push'la gelen üretim derlemesinde çalışır ve o sırada commit'i/etiketi tarar. Taranan commit okunamazsa derleme iptal edilir (güvenli yön). Betik yalnız `CONTEXT=production`'ı keser; `deploy-preview` ve `branch-deploy` eskisi gibi derlenir.

`main`'e giden her PR başlığı `[skip netlify]` ya da `release:` taşımalıdır; CI'daki `Deploy kapısı` işi aksi halde kırmızı olur. Bu kapı `main` için zorunlu kontroldür; yalnız `main`'e giden PR'larda koşar.

**Kural:** `main`'e değişiklik **yalnız PR + yeşil CI** ile girer; doğrudan push, force push, `--admin` ve bypass yoktur.

**Üretim dalı `main`'dir:**
- **Taşınmaya kadar `main`'e `release:` başlıklı PR birleştirilmez; bunun tek istisnası kurucunun açık sözüdür.** `main` 2.0 adayını taşır: tek sayfalık bir düzeltme için bile `release:` birleştirmek, eski sunucuya `main`'in tamamını yayınlar. Aşağıdaki yayın tetiği adımları ancak bu sözle uygulanır. Söz yokken canlıdaki bozukluğun yolu geri almadır (§5).
- `main`'e giren bir `release:` birleşmesi üretim yayınıdır; işaretsiz ya da `[skip netlify]` taşıyan birleşme yayın başlatmaz.
- **3D deneyim sahnesinin (`src/components/experience`) açılış kararı sürerken `main`'e `release:` başlıklı PR açılmaz ve birleştirilmez.** Sahne yalnız `NEXT_PUBLIC_W8_EXPERIENCE=1` ile derlenen yapıda açılır (varsayılan kapalı; `netlify.toml` bu bayrağı açmaz). `main` kodu sahneyi içerir, ama bayrak kapalı derlenince ana sayfa 2B vitrindir ve sahne kodu hiç yüklenmez. CI'da yayın kapısı bu bayrak KAPALI üretim kipidir; bayrak açık kip ayrı bir regresyon işidir ve o da yeşil olmalıdır. İlk yayın sahnesiz yapılacağı için bayrak açılmadan `release:` kararı verilmez. `main`'e giren her PR `[skip netlify]` taşır.

**Deploy öncesi ön koşul (her seferinde, sırayla):**
1. Panelde kredi okunur: kalan ≥ 15 + güvenlik payı (§2 eşikleri; KIRMIZI bölgede deploy yok).
2. Aylık sayaç n < 6 ve yeni satır açıldı (kayıt sistemi, depo dışı).
3. Değişiklik yalnız PR ile, CI yeşil.
4. Üretim dalı doğru (panelde `main`).
5. Önceki canlı yayının kimliği "dönüş noktası" olarak kayıt sisteminde (§5). **İlk yayın için `89491bf` yayın kimliği kayıtta olmadan yayın yapılmaz** (kimliği kurucu okur, §11-B; şu an kayıtta yok).
6. Erişilebilirlik beyanındaki (`/accessibility`) ölçüm tarihi ve sonucu güncel mi? Yayın erişilebilirliği etkileyen bir değişiklik içeriyorsa beyanın "Son ölçüm" tarihi ve "ne ölçtük" cümlesi, yeni bir denetimle uyuşmuyorsa yayından önce güncellenir ya da beyan eski ölçümü açıkça eski olarak gösterir (tek sabit: `LAST_MEASURED`, `src/app/[locale]/accessibility/page.tsx`).

**Yayın tetiği: tam biçim ve birleştirme komutu.** Karar sahibi: geri alma kararını `Yulalab Orchestration` verir; yayın için taşınmaya kadar kurucunun açık sözü gerekir (yukarıda); `release:` birleştirmesini Yönetim'in görev emriyle Altyapı yapar; kurucu yalnız panelde uygular (§11).
1. Kurucunun yayın sözü ve ön koşullar (yukarıdaki altı madde) tamam.
2. Tetik, `main`'e giden bir PR'ın birleşme commit'idir. PR başlığı **satır başında** `release:` ile başlar, iki nokta hemen ardından, küçük harf: `release: <yayının adı>`.
3. Birleştirme komutu (merge commit; gövde satırı açıkça verilir, böylece tarama commit'inde `release:` satırı garanti olur): `gh pr merge <N> --merge --body "release: <yayının adı>"`. **`--body` ZORUNLUDUR ve yalnız bu yol kullanılır; squash yolu yoktur.** Neden: squash'ta GitHub gövdeye PR'ın commit mesajlarını koyar ve bu depoda her commit `[skip netlify]` taşıdığı için Netlify derlemeyi `ignore` betiğine gelmeden **sessizce atlar** (tetik çalışmaz, yayın olmaz). Merge commit'te varsayılan gövde PR başlığıdır; yine de açık `--body` her durumda `release:` satırını garanti eder. `--admin` yok.
4. Betik **tüm commit mesajını** tarar, yalnız ilk satırı değil (GitHub merge commit'inde başlık gövdededir). `release` sözcüğü satır başında değilse (`docs: how to release: later`) tetik sayılmaz. Betik büyük harfli `Release:` ya da baştaki boşluklu başlığı tetik saymaz (başlık kapısı `deploy-title-gate.py` bunları kabul eder; sonuç güvenli yöndedir: kapıdan geçer ama derleme iptal olur, yani yayın başlamaz). Etiket yolu: `release-*` ya da `release/*` etiketi yalnız bir push'la birlikte derleme başlatır; asıl yol commit mesajıdır.
5. **Uyarı:** başlık kapısı (`Deploy kapısı`) yalnız `main`'e giden PR'larda koşar; başka bir dala giden (yığılı) PR'da başlığı denetleyen kapı yoktur. `release:` başlığı yalnız bilinçli yayın PR'ına yazılır (her `release:` birleşmesi ~15 kredilik yayındır); diğer her PR `[skip netlify]` taşır.
6. **Kuru prova (2026-12-02; canlıya yayınsız):** gerçek `.github/netlify/ignore-build.sh` geçici git deposunda `CONTEXT=production` ile iki yönde koşuldu: `release:` merge/düz commit/`release-*` etiketi (squash yolu denendi ama depoda KULLANILMAZ, md.3 `--body` uyarısı) → çıkış 1 (DERLE); sıradan commit, `[skip netlify]` birleşmesi, satır başında olmayan `release:`, ilgisiz etiket, okunamayan commit → çıkış 0 (İPTAL); `deploy-preview` ve `branch-deploy` betikle değişmez. Başlık kapısı: `release:` ve `[skip netlify]` geçer, işaretsiz başlık kırmızı. Çıktı yönetim kayıt sisteminde (depo dışı); aynı senaryolar depoda `.github/ci/test-netlify-ignore.py` içinde kalıcıdır. **Netlify'ın gerçek derleme ortamında `git log`/etiket okunabilirliği ilk üretim derleme logundan doğrulanacak** (§9 md.12).

**Mağaza zorunlu adresler (canlı doğrulamada ve geri alma ölçütünde):** YL-LANG'dan beri İngilizce öneksiz, diğer 13 dil `/<dil>` önekiyle (örn. `/tr/privacy/lifeos`); eski `/en/...` adresleri 307 ile öneksiz adrese gider; tam 14 dil taraması `live-readback.py`'dedir.

| Ürün | Zorunlu adresler (kaynak: `scripts/release/live-readback.py` rota listesi) |
|---|---|
| LifeOS | `/privacy/lifeos` · `/delete-account/lifeos` |
| Motion ailesi (Ostinato dahil; eşleme doğrulanmadı) | `/privacy/motion` · `/delete-account/motion` |
| Braavolabs | `/privacy/braavolabs` |
| Burun Farkı | `/privacy/burunfarki` |
| Ortak (tüm ürünler) | `/privacy` · `/terms` · `/support` · `/contact` · `/portfolio-registry.json` |

Mağaza panellerinde (App Store Connect / Google Play) girili adres listesi **okunmadı** (doğrulanmadı); bu tablo sitedeki rotalardan türetildi. Kurucu/Yönetim mağaza kayıtlarındaki adresleri bu tabloyla bir kez karşılaştırır (açık iş, §9 md.14).

**Yayından sonraki 10 dakika (sahibi: Altyapı; panel okumasını kurucu/Yönetim yapar):**
1. **0–3 dk:** panelde son yayın "Published" ve kaynak commit `release:` birleşmesi (kurucu ya da Yönetim okur).
2. **3–5 dk:** her mağaza zorunlu adres için durum kodu (gövde için §2 md.1'deki komutu kullan): `for p in /privacy /privacy/lifeos /privacy/motion /privacy/braavolabs /privacy/burunfarki /terms /contact /support /delete-account/lifeos /delete-account/motion /portfolio-registry.json; do printf '%s ' "$p"; curl -s -o /dev/null -w '%{http_code}\n' "https://yulalab.com$p"; done`. **Hepsi 200 olmalı.**
3. **5–9 dk:** `python3 -I scripts/release/live-readback.py <out.json> [yerel-taban]` ile canlı ile yerel derleme karşılaştırılır (varsayılan yerel taban `http://localhost:3345`: önce `pnpm exec next start -p 3345`; yerel `next start` ağır iştir: ortak ağır iş kilidi altında koşulur).
3b. **Mağaza kayıtları:** `store-readback` iş akışı elle tetiklenir (Actions → "Daily store readback" → Run workflow; kredi harcamaz) ve yeşil görülür: mağaza sayfalarını ve mağazaların tuttuğu bütün adresleri okur (`store-readback.md`).
4. **Karar:** hepsi 200 + readback eşit + `store-readback` yeşil → kayıt: yeni "dönüş noktası" (bu yayının kimliği + kaynak SHA) ve sayaç +1. **Bir mağaza zorunlu adresi 200 değilse → hemen §5 madde 3 (doğrudan geri alma)**; ileri düzeltme beklenmez.
5. **10. dk:** Yönetim'e tek satır: `canlı doğrulama: n/n adres 200 · readback eşit/fark · karar`.

**Sayaç kuralı:** n = 5 → bütçe daralıyor, yönetime bildirilir; n = 6 → yeni üretim deploy'u yalnız `Yulalab Orchestration` kararıyla (sonraki dönem ya da acil güvenlik düzeltmesi); dönemin 6'sında sayaç sıfırlanır. Deploy 2026-12-06 11:00 TRT'ye dek yoktur; sonrasında karar `Yulalab Orchestration`'dadır.

**Doğrulanmayanlar:**
- İptal edilen derlemenin kredi yemediği Netlify belgesinde yazmıyor (doğrulanmadı); ilk iptalden sonra panelde sayaç kontrol edilir.
- Netlify tarafında dal/önizleme deploy'unun kapalı olduğu ölçülmedi.
- `git log`/etiket erişimi ve `CONTEXT` doluluğu ilk üretim derleme logundan okunacak.

---

## 4. Uptime alarmı ve kime ulaştığı

**Kurulum:** ayrı durum deposu `yulalab-status` (herkese açık, MIT, Upptime), durum sayfası GitHub Pages'te. Her **15 dk**, 14 adres yoklanır (adres listesi `yulalab-status` deposundaki `.upptimerc.yml` içindedir; depo yerelde yok, listede `links.yulalab.com`'un olup olmadığı **doğrulanmadı**, §9 md.15). Site yanıt vermezse kendiliğinden issue açılır (`🛑 … is down`) ve **kurucunun GitHub hesabına atanır**. Bildirimin ulaştığı depo bildirim kutusundaki `reason=assign` satırlarıyla görüldü (2026-12-01). **E-posta teslimi doğrulanmadı.**

**Sınırlar:**
- Upptime'ın `Setup CI` ve `Update Template CI` iş akışları kapalıdır (varsayılan belirteçte `workflows` izni yok; çözüm bir kişisel belirteç sırrı girmektir, bu kurucu kararıdır). `.upptimerc.yml` değişirse iş akışları yeniden üretilmez; adres listesi değişikliği kurucu işidir.
- Alarm bir insana yalnız GitHub bildirimiyle ulaşır (web, mobil uygulama ya da e-posta; kurucunun bildirim ayarına bağlı). İkinci bir kanal yok. Öneri: kurucu GitHub bildirimini e-posta ve mobil için açar, bir test issue'suyla kanıtlar.
- `store-readback` her gün 07:17'de (İstanbul; `17 4 * * *`) kendiliğinden çalışır, elle de başlatılabilir. Kırmızı çalışmayı GitHub, zamanlama satırını son değiştiren hesaba bildirir: `store-readback.md`.
- **Netlify zamanlı işlevlerin hataları bu kanala bağlı değildir:** `mail-drain`/`purge-daily` hatası yalnız Netlify işlev günlüğünde görünür (§6).

**Müdahale (issue açıldı):**
1. Hangi adres? Tek adres mi, hepsi mi? (hepsi → site/sağlayıcı; tek → rota/içerik.)
2. Durum kodu VE gövdeyi birlikte oku (§2 müdahale md.1'deki komut; `curl -sI` gövdeyi getirmez ve `usage_exceeded` gövdede gelir); `503 usage_exceeded` → §2; yayın sonrası `5xx` → §5; `404` → rota/yayın. **Yalnız `links.yulalab.com` kapalıysa** → §5b.
3. Issue'ya tek satır sebep ve sahip yazılır; çözülünce Upptime issue'yu kendiliğinden kapatır (kapanmazsa elle).
4. 1 saatten uzun sürerse yönetime; kullanıcıya dönük açıklama gerekiyorsa içerik ekibine (kurucuya sade metin).

---

## 5. Geri alma yolu

**Yayın modeli:** üretim dalı `main`'dir. Ona gelen push `release:` önekli commit ya da `release-*` etiketi taşıyorsa derlenir (etiket tek başına derleme başlatmaz, bir push gerekir).

**Geri alma hedefi: `89491bf`'nin KENDİ yayını** (site kapanmadan önceki son sağlıklı canlı). Panelde "Publish deploy" (kurucunun hesabı) ile dönülür; Netlify belgesine göre önceki üretim yayınına dönüş **0 kredi, yeni derleme yok, anlıktır** (*panelde ilk kullanımda doğrulanacak*). README'de geçen eski deploy kimlikleri `89491bf`'den öncekidir ve geri alma hedefi sayılmaz. **`89491bf` yayın kimliği (md.8, 2026-12-02): kayıtta YOK ve burada uydurulmaz — kurucu okuyacak.** Kimlik = Netlify'ın Deploys listesinde kaynağı `89491bf` olan yayının sayfa adresindeki uzun kod (§11-B adım 1; sır değildir). Kayıt satırı: `dönüş noktası · yayın kimliği: <kurucu okuyacak> · kaynak 89491bf · okuyan/tarih`. **Bu kayıt olmadan ilk yayın yapılmaz** (§3 ön koşul 5). Kurucu o yayını listede bulamazsa (Netlify eski yayınları silmiş olabilir) bu bir ENGEL'dir: Yönetim'e yazılır, geri alma hedefi yeniden kararlaştırılır.

**Otomatik yayın uyarısı:** otomatik yayın açıkken sonraki üretim yayını geri almanın üstüne yazar. Geri almadan sonra ya **deploy kilidi** (panel) açılır ya da üretim dalı geri alınan sürümle tutarlı tutulur; aksi halde bir sonraki `release:` birleşmesi geri almayı siler.

**Geri alma kararı `Yulalab Orchestration`'ındır**. **Kurucu yalnız panelin elidir:** panel erişimi yalnız kurucudadır, Netlify'daki düğmeye o basar (sade adımlar §11-B); karar sorulmaz. Kurucuya ulaşılamıyorsa panelden geri alma için yedek yol **yoktur** (açık risk, §9 md.13): Yulalab Orchestration kurucuya ulaşmayı dener, ulaşılamazken ileri düzeltme PR'ı (`main`'e, yeşil CI) hazırlanır; yeni yayın taşınmaya kadar kurucunun sözünü ister (§3), `release:` birleştirmesini Yönetim'in emriyle Altyapı yapar.

**Geri alma sonrası (sırayla, md.9):** (1) kurucu "geri aldım, kilitledim" yazar (§11-B); (2) Altyapı canlı doğrulamayı yeniden koşar (§3 "10 dakika" listesi) ve sonucu yazar; (3) kök neden PR'ı hazırlanır, `release:` tetiği **yoktur** (düzeltme yayını ayrı karar); (4) düzeltme canlı doğrulamayı geçince Yulalab Orchestration kurucuya "kilidi aç" der, kurucu kilidi kaldırır (§11-B). **Kilitliyken derleme yine yapılır:** Netlify'da otomatik yayın kilitliyken Git push'u derlenir, yalnız yayına çıkmaz; yani kilitliyken bir `release:` birleştirilirse derleme ≈15 kredi yer ama canlıya çıkmaz (kaynak: Netlify "Deploys" belgesi, "Lock publishing"; panelde denenmedi, **doğrulanmadı**). Bu yüzden kilitliyken `release:` birleştirilmez. Kilidi açma sahibi: kurucu; hatırlatma sahibi: Yulalab Orchestration.

**Karar ağacı (yayın sonrası bozukluk):**
1. **Kapsam:** tek sayfa/başlık mı, site mi? `python3 -I scripts/release/live-readback.py <out.json> [yerel-taban]` ile canlı ile yerel `next start` derlemesi karşılaştırılır (varsayılan yerel taban `http://localhost:3345`, `pnpm exec next start -p 3345`).
2. **Küçük/izole** (tek sayfa/başlık; **mağaza zorunlu adresi DEĞİL**) → ileri düzeltme: `main`'e düzeltme PR'ı + yeşil CI; düzeltme `[skip netlify]` ile girer ve sonraki yayını bekler. Taşınmaya kadar `release:` tetiği yalnız kurucunun açık sözüyle çekilir, çünkü `main`'in tamamını yayınlar (§3); çekilirse yeni deploy = aylık sayaçtan 1 ve önce §3 ön koşulu sağlanır.
3. **Site kırık / güvenlik / bir mağaza zorunlu adresi (§3 tablosu) 200 değil** → ileri düzeltme BEKLENMEZ: kurucu panelde `89491bf` yayınını (ya da sonradan alınmış daha yeni sağlıklı dönüş noktasını) "Publish deploy" ile yayınlar (§11-B) → deploy kilidi → canlı doğrulama → kayıt → kök neden PR'ı. Gerekçe: mağaza incelemesi ve kullanıcılar bu adreslere bağlıdır; adresin kırık kalması ileri düzeltmenin süresinden pahalıdır.
4. Geri alma sonrası sayaç satırına "geri alma" yazılır; **geri alma sayacı artırmaz (0 kredi, yeni derleme yok); düzeltme yayını artırır (+1)**. **Sır sızıntısı ya da veri bütünlüğü** şüphesi varsa §8.
5. Her deploy öncesi "dönüş noktası" (mevcut canlı deploy kimliği + kaynak SHA) kayıt sistemine yazılır.

**Veritabanı migration'ı** geri alınmaz (yalnız ekleyen migration'lar); geri dönüş ileri düzeltmedir. Veri silen migration kurucunun sözünü ister. 0008 canlıya uygulandıktan sonra sayım/silme şemasındaki her değişiklik yalnız yeni bir migration dosyasıyla gelir; uygulanmış migration dosyası değiştirilmez.

---

## 5b. Bağlantılar sitesi: `links.yulalab.com`

**Ne:** YULA Lab ürün dizini; saf statik HTML/CSS/JS (derleme ve çalışma zamanı bağımlılığı yok; kaynak bu deponun yanındaki `links/` klasörü). Ürün listesi `https://yulalab.com/portfolio-registry.json`'dan gelir; ağ/veri hatasında sayfa kendisi son bilinen anlık görüntüye düşer (README). `links/` ayrı bir git deposudur (`links/.git`) ve `links/README.md` Netlify'da "Not linked" der (otomatik yayın olmayabilir). Kredinin `yulalab.com` ile ortak olduğu (aynı Netlify hesabı) §2'de yazılıdır ama kaynağı bu belge için yeniden okunmadı: **doğrulanmadı**; ortaksa kredi biterse ikisi birlikte kapanır. Ayrı depo/Netlify proje adı ve yayın biçimi (kendi dalından otomatik mi) bu belge için okunmadı: **doğrulanmadı** (§9 md.16); kurucu/Yönetim kayda yazar.

**Sahipler:** teşhis ve `links/` kaynağı Altyapı; panel işleri (yayın, geri alma, alan adı) kurucu; karar `Yulalab Orchestration`.

**Ayırıcı teşhis (yalnız `links` kapalıyken):**
1. `yulalab.com` da kapalı mı? Evet → §2/§4 (kredi ya da site). Hayır → 2.
2. `curl -s -o /tmp/links-body.txt -w 'HTTP %{http_code}\n' https://links.yulalab.com/ ; head -c 300 /tmp/links-body.txt`:
   - **Bağlanamadı / sertifika hatası** (curl çıkış 6, 7, 35 ya da 60): alan adı ya da sertifika (Netlify "Domains" ekranı ve DNS sağlayıcısı; kurucu).
   - **404:** `links` yayını (son yayın başarısız, yanlış yayın dizini ya da silinmiş yayın) → Altyapı `links/` kaynağını kontrol eder; kurucu panelde önceki sağlıklı yayını "Publish deploy" ile açar (§11-B, `links` projesi).
   - **503 / `usage_exceeded`:** kredi (§2); `yulalab.com` da kapalı olmalıydı, değilse 1'i yeniden dene.
   - **200 ama içerik boş/eski:** registry okunamıyor olabilir → anlık görüntü gösterilir (kasıtlı güvenli davranış); `portfolio-registry.json`'u (§3 tablosu) denetle.
3. Geri alma: §11-B'nin `links` projesindeki karşılığı; `links` yayınının kredi harcayıp harcamadığı **doğrulanmadı** (§9 md.16).

**Gece kuralı (ÖNERİ; onay `Yulalab Orchestration`'ındır):** yalnız `links` kapalıyken (ana site ve mağaza zorunlu adresleri 200) kimse uyandırılmaz; Upptime issue'su açık kalır, ertesi gün 09:00 TRT'de Altyapı §5b teşhisini yapar. Ana site ya da bir mağaza zorunlu adresi kapalıysa (**önem sınıfı 1**) §5 madde 3'teki geri alma ölçütü **önceden verilmiş karardır; kurucuya karar sorusu sorulmaz.** Kurucu bildirimi (§4) görürse Kart B2'yi uygular; görmezse sabah ilk iş Yulalab Orchestration kurucuya B2'yi gönderir. Kullanıcıya dönük açıklama gerekirse içerik ekibine (rol: `Yulalab İçerik`) not düşülür.

---

## 6. Zamanlı işlevler ve iş akışları: `mail-drain` ve `purge`

**Önce hangi sürümün çalıştığına bak** (2026-12-02 depo okuması; sürümler arası fark vardır):

| | Canlı son yayın `89491bf` | `main` |
|---|---|---|
| `mail-drain` zamanlaması | `*/15 * * * *` (15 dk) | `0 * * * *` (saatlik) |
| `LEADS_ENABLED` kapısı (form kapalıyken çağrısız) | yok | var |
| `purge-daily` | `0 1 * * *` UTC, `GET /api/purge` | aynı |
| `purge-db.yml` + migration `0007` | yok | var |
| `purge-count.yml` + migration `0008`, `0026` (yalnız sayım) | yok | var |
| `ignore-build.sh` (deploy kapısı) | yok | var |

**Durum:**
- `mail-drain` (Netlify işlevi): canlı sürümde her 15 dk, kapısız; `main`'de saatlik ve `LEADS_ENABLED` ≠ `1` iken siteyi hiç çağırmaz. Açıkken (iki sürümde de) `GET /api/mail` + `Authorization: Bearer $CRON_SECRET`.
- `purge-daily` (Netlify işlevi, iki sürümde de): `0 1 * * *` UTC, `GET /api/purge`; `CRON_SECRET` girildiği an **günlük canlı silmeyi başlatır** (aşağıdaki kurucu kapısı).
- `main`'de çift yol: veritabanına doğrudan `purge_expired()` iş akışı (`purge-db.yml`) birleşti, **etkinleştirilmedi** (migration 0007 canlı veritabanına uygulanmadı, `YULA_PURGE_DATABASE_URL` Actions sırrı girilmedi). Canlı sürümde bu iş akışı ve migration yoktur.
- `purge-db.yml` (`main`): yalnız `workflow_dispatch`; `dry_run` varsayılanı `true`; gerçek koşu `confirm=purge-expired` ister; **sayı yazmaz** (günlüğü herkese açıktır): yalnız işe yarayıp yaramadığını söyler, sayılar önce ve sonra kendi bilgisayarında `scripts/ops/purge-count-report.ts` ile alınır; **sır yoksa "atla" yazıp YEŞİL biter.**
- **Yalnız sayım:** `purge-count.yml` (`main`) elle tetiklenir, **silemez** ve **sayı yazmaz** (günlüğü herkese açıktır): tablo başına yalnız `readable`, `not readable` ya da `missing` der, son ikisinde KIRMIZI biter. Sayıları ve yaşları kendi bilgisayarında koşan `scripts/ops/purge-count-report.ts` verir ([`purge-count.md`](purge-count.md)). İkisi de `YULA_COUNT_DATABASE_URL` ile okur; o rolün tek yetkisi dört görünümde SELECT'tir: `purge_pending_counts` (`0008`), `field_speed_report` (`0022`), `purge_due_ages` (`0026`), `visit_full_days` (`0027`); `0024` sonrası bir de ziyaret toplamlarını veren `visit_totals()` işlevini çağırır (silme, güncelleme, ekleme yok; `purge_expired()` çalıştırma yok; tablo okuma yok). `purge_pending_counts`, `purge_expired(true, now())` ile aynı satırları verir: 0010'dan önce beş, 0010 uygulandıktan sonra yedi, 0021 uygulandıktan sonra sekiz, 0022 uygulandıktan sonra dokuz, 0025 uygulandıktan sonra on (aşağıdaki istek sayacı temizliği maddesi; test eşitliği doğrular). Sır yoksa iş "purge-count cannot count" ile KIRMIZI biter (YENİ-31). **Uygulama sırası 0004 → 0007 → 0008; 0004 tekrar koşulmaz** (0008'in eklediği dört politikayı 0004'ün son kontrolü reddeder). Görünümün sahibi oturum açamayan (NOLOGIN) ayrı bir roldür; migration rolü onun haklarını devralmaz, böylece tabloları okuyamaz (0004'ün "sahip de görmez" sınırı korunur). **Kurucu işi:** `0008`'i uygulamak (`db/operations/apply-0008-purge-count-view.sql`), iki rolü açmak (görünüm sahibi NOLOGIN; sayım rolü `CONNECTION LIMIT 2`, `statement_timeout = '10s'`, mümkünse `REVOKE TEMPORARY ON DATABASE … FROM PUBLIC`; tam komutlar o dosyanın başlığında), çalıştırmanın çevresinde yalnız yönetim hakkını vermek ve geri almak (`GRANT <görünüm sahibi> TO <migration rolü> WITH ADMIN TRUE, INHERIT FALSE, SET FALSE` / çalıştır / `REVOKE <görünüm sahibi> FROM <migration rolü>`; SET üyeliğini dosya kendi işleminde alıp geri verir; tam komutlar `apply-0008` başlığında, ayrıntı aşağıdaki istek sayacı temizliği maddesinde), **yalnız sayım sırrını** girmek: **numaralı adım sırası aşağıdaki "İlk girilecek sır" bölümündedir**. Silen iş akışı ayrıdır; koruma (WEB-177): `purge-db.yml` işi `purge-prod` GitHub ortamına bağlıdır (zorunlu onaylayan kurucu; yalnız `main` dağıtabilir); her koşu, sır yokken biten "atla" koşusu dahil, kurucu onayını bekler. Silme sırrı yalnız bu ortamın ORTAM sırrı olarak girilir, depo sırrı olarak değil.
- **İstek sayacı temizliği (migration `0010`):** `purge_expired()` ve sayım görünümü artık yedi hedefi kapsar: beş eski hedef + `request_gate_buckets` (penceresi bitmiş sayaçlar) + `request_gate_salts` (iki günden eski gün tuzları, UTC gece yarısı sınırı). Tek kaynak `purge_due_schedule` görünümüdür (yalnız silme rolü okur; sayım rolü hiçbir yeni hak almaz). **Uygulama sırası 0004 → 0007 → 0008 → 0009 → 0010; 0010'dan sonra 0007/0008/0009 yeniden koşulmaz** (0010'u yeniden koşmak yalnız `0012` uygulanana kadar güvenlidir; sonrasında yalnız `0013`, `0017` uygulandıysa yalnız `0017`, ardından `0018` ve (uygulandıysa) `0021`, `0022`, `0025` yeniden koşulur, yoksa açık veri talebi 90 gün yerine 30. günde silinir). `REQUEST_GATE_ENABLED` bayrağı ancak 0010 uygulanıp bir gerçek temizlik koşusundan sonra açılır (koşul testle sabit: pencere süresi geçmiş sayaç ve iki günden eski tuz kalmaz). **Kurucu işi (bir kez, PostgreSQL 16+):** (a) migration rolüne görünüm sahibi üzerinde yönetim hakkını yalnız koşunun çevresinde ver ve geri al: `GRANT <görünüm sahibi> TO <migration rolü> WITH ADMIN TRUE, INHERIT FALSE, SET FALSE` / koştur / `REVOKE <görünüm sahibi> FROM <migration rolü>` (kalıcı bırakılırsa migration rolü kendine SET verip 6 tabloyu okuyabilir). 0010 ve 0008 geçici SET üyeliğini kendi işleminde alıp geri verir, hata olursa üyelik kalmaz. Koşular arasında denetim sorgusu satır döndürmemeli: `SELECT pg_get_userbyid(member), admin_option, inherit_option, set_option FROM pg_auth_members WHERE roleid = '<görünüm sahibi>'::regrole;`; (b) `REVOKE TEMPORARY ON DATABASE <veritabanı> FROM PUBLIC` (gerekenlere geri `GRANT`) — açıksa 0010 reddeder; (c) sayım rolünün `statement_timeout` değeri varsayılandır, kilit değildir (PostgreSQL'de rol kendi oturumunda değiştirebilir); sert sınır bağlantı limiti, görünümün küçük sabit maliyeti, sırrın yalnız elle tetiklenen iş akışında oluşu ve varsa bağlantı havuzu/vekil katmanındaki süre sınırıdır.
- **Silme rolünün yetkisi (YL-061d, migration `0016`):** `/api/purge` gerçek silme rolüyle `permission denied for table event_outbox` (42501) ile düşüyordu: `FOR UPDATE` kilidi UPDATE yetkisi ister, rolde yoktur. Kod artık kilit istemez; role yeni yetki verilmedi. `0016` rolün fazla yetkisini geri alır: beş form tablosunda yalnız tarih, durum, tür ve kimlik sütunlarını okur (ad, adres, mesaj, posta içeriği okunamaz), istek sayacında yalnız iki tarih sütununu okur (günün tuzu ve anahtarlar okunamaz) ve bir istekte tek değişikliği yapabilir: bekleyeni süresi dolmuş yapmak (kısıtlayıcı politika; isteği "doğrulanmış" yapamaz). **Canlı sıra (kurucu kapısı, YENİ-30): … `0011` → `0012` → `0013` → `0014` → `0015` → `0016` → `0017` → `0018` → `0019` → `0020` → `0021` → `0022` → `0023` → `0024` → `0025` → `0026` → `0027` → site kodu → silmeyi açmak (ayrı kurucu sözü).** `0015` yoksa `0016` kendini reddeder, kodun istek silme adımı da hata verir (503) ve hiçbir isteği silmez. **DELETE yetkisi satır bazında sınırlıdır:** sayaç tablolarında `0018`, form tablolarında `0020` ile. Bu rolün adresi sızarsa kişisel veri okunamaz ve yalnız süresi dolmuş satır silinebilir; `0020` uygulanmamışsa form tablolarında bu sınır yoktur.
- **Elle `purge_expired(false)` (YL-061e, migration `0017`):** `0017` ile elle yol `/api/purge` ile aynı kuralı ve aynı kilit sırasını kullanır: önce postalar, sonra istekler. İki dakikadan yeni gönderim işareti olan posta ve isteği sonraki koşuya kalır. İkisi aynı anda ya da posta gönderimi sürerken çalışabilir: yanlış satır silinmez, biri ötekini bekler. Elle koşuda her tek kilit beklemesi en çok 5 sn'dir (toplam süre daha uzun olabilir); site yolunun istek dışındaki adımlarında böyle bir sınır yoktur. Süre dolarsa ya da PostgreSQL bir kilitlenmeyi çözerse elle koşu hiçbir şey silmeden hata verir (site yolunda yalnız o adım geri alınır, 503); yeniden koştur. Silme uzun sürerse o andaki posta koşusu da yarıda kalabilir (`aborted`, 503) ve nadiren bir postayı `held` bırakır: posta kaybolmaz ama elle serbest bırakılır (`mail-recovery.md`, 5. adım); veri talebi doğrulama postası ise `retrying` olur ve kendiliğinden yeniden gönderilir (YL-061c3). Bu yüzden elle gerçek koşudan sonra posta koşusunun `held` sayısına bak. Deneme koşusu (`purge_expired(true)`) o anda gerçek koşunun sileceği sayıları verir. **`0017` uygulanmamışsa eski kural geçerlidir: ikisi birlikte ve posta gönderimi sürerken çalıştırılmaz.** `0017`'den sonra `0007`, `0010`, `0012`, `0013` koşulmaz (eski işlevi geri getirir); tekrar gerekirse yalnız `0017`, ardından `0018` ve (uygulandıysa) `0021`, `0022`, `0025` koşulur, geri almak için `0013`. Sınırlar aynıdır.
- **Sayaç, kanıt ve tuz satırları (YL-061f, migration `0018`):** `/api/purge` artık `request_gate_buckets` (sayaçlar ve kullanılmış ALTCHA kanıtları) ve `request_gate_salts` tablolarını da temizler; elle koşu aynı kuralı kullanır. Satır, bitişinden 15 dakika sonra silinir; site ile veritabanı saatinden geride olan geçerlidir, bu yüzden 15 dakika ileri bir saat erken silmez. `0018` bunu veritabanında da zorlar: silme rolü ne yazarsa yazsın süren bir sayacı ya da hâlâ kullanılabilecek bir kanıtı silemez. Yeni yetki yoktur; rol yalnız bitiş tarihini ve günü okur. Site yolu en az 1.000 satırlık adımlarla (aynı anda biten günlük sayaçlar tek adımda gider), elle koşu tek işlemde siler (yerelde 100.000 satır yaklaşık 0,1 sn). **En uzun ömür (günlük koşu çalışırken):** sayaç 25 saat, kanıt 24 saat 36 dakika, tuz 49 saat (tuz için 48 saat sözü verilemez, üç gün denir), artı koşunun gecikmesi. **Bir koşu kaçarsa 24 saat eklenir** (sayaç 49 saat, tuz 73 saat olabilir: sayaçta 48 saat, tuzda üç gün sözü birer saat aşılır): veritabanı kendiliğinden silmez, tablodaki 48 saat kuralı yalnız bitiş tarihini sınırlar. O arada yalnız iki şey siler: kapı açıkken gelen yeni form gönderimi (açtığı sayacın iki katı kadar eski satır) ve elle koşu. **Kaçan koşu nasıl görülür:** yanıttaki `gate` alanı ve her koşuda günlüğe yazılan `request gate purge: {…}` satırı yalnız sayı verir (zamanlayıcı yanıtı saklamaz, günlük satırına bakılır): `deleted`, `salts`, `overdue` (dünkü koşunun silmesi gerekenler; 0'dan büyükse koşu kaçmıştır ya da bugünkü koşu 15 dakikadan çok gecikmiştir, günlüğe ayrıca `request gate purge: rows an earlier run should have deleted` yazılır), `remaining` (kalan satır). Koşu hiç çalışmıyorsa bu sayı da gelmez: `purge-daily` son koşu zamanına bakılır, gerekirse `purge-count.yml` ile sayılır ve elle koşulur. **Canlı sıra:** … `0016` → `0017` → `0018` → `0019` → `0020` → `0021` → `0022` → `0023` → `0024` → `0025` → `0026` → `0027` → site kodu → silmeyi açmak (kurucu sözü) → zamanlanmış bir koşunun günlük satırını okumak → ancak sonra `ALTCHA_ENABLED` / `REQUEST_GATE_ENABLED`. Bu sınır silme rolü içindir: form rolü (intake) sayaçları yazdığı için onun adresi sızarsa sayaçlar ve kanıtlar bozulabilir. `0018` kapı kapalıyken uygulanır. Geri alma: `0017` yeniden koşulur ve `0018` başlığındaki iki `DROP POLICY` çalıştırılır (`0021`, `0022` ya da `0025` uygulanmışsa önce onlar geri alınır); bayraklar açıksa önce onlar kapatılır.
- **Saatlik posta sayısı (YL-062, migration `0021`, `mail_quota_hours`):** yalnız saat ve iki sayı, kişisel veri yoktur; tablo olmadan site eskisi gibi çalışır. Sayım kota kapalıyken de sürer ve hiçbir postayı durdurmaz. `purge_expired()` ve iki görünüm sekizinci hedefi kazanır; `/api/purge` kendi adımında siler (yanıtta `mailCounts`; tablo yoksa `null`). Ömür 62 gün (1488 saat), daha yenisini veritabanı sildirmez. `0021` posta rolüne `leads.display_locale` sütununu okuma hakkı da verir (başvuru notu sayfa dilini yazar). `0021`'den sonra yeniden koşma sırası: `0017` → `0018` → `0021` ya da `0020` → `0021` (`0025` uygulanmışsa onun maddesindeki sıra geçerlidir; `0017` tek başına yetmez: `0021` kendini reddeder). Tablo asla `CASCADE` ile silinmez: silme görünümlerini de götürür. Kota: `mail-quotas.md`.
- **Hız sayacı (YL-103, migration `0022`, `field_speed_counts`):** yalnız sayı, kişisel veri yoktur; tablo olmadan site eskisi gibi çalışır. `purge_expired()` ve iki görünüm dokuzuncu hedefi kazanır; `/api/purge` kendi adımında siler (yanıtta `speedCounts`; tablo yoksa `null`). Ömür haftanın başından 13 hafta, daha yenisini veritabanı sildirmez. Sayılar yalnız `field_speed_report` görünümünden, sayım rolüyle okunur ve 100 ölçümün altında gösterilmez. `0021`'den sonra yazılan yeniden koşma kuralı burada da geçerlidir: `0017`, `0018` ya da `0021` koşulursa hemen ardından `0022` koşulur (`0025` uygulanmışsa onun maddesindeki sıra). Tablo asla `CASCADE` ile silinmez. Ayrıntı: `field-speed.md`.
- **Veri talebi işlevleri (YL-052f, migration `0023`):** bağlantı doğrulama ve talep kapatma veritabanı işlevleriyle yapılır (`verify_data_request`, `complete_data_request`); yalnız form rolü çağırır. `0023` hiçbir yetkiyi almaz, eski ve yeni kod onunla çalışır. Form rolünün `data_requests` üzerindeki `UPDATE` yetkisi ayrı bir ikinci adımda alınır: `db/operations/second-step-0023-request-rights.sql`, **yalnız yeni kod her kopyada yayında ve okunmuşken**. İkinci adımdan sonra eski sürüme dönülecekse önce ikinci adım geri alınır (başlığında iki satır), yoksa doğrulama ve kapatma 503 döner. 400 ms içinde kilit alamazsa hiçbir şey değiştirmeden durur, yeniden koşulur. Hemen ardından `access-backup.sql` yeniden koşulur, yoksa yedek yeni tabloda durur. `0023`'ün uygulandığı site kodundan önce `read-live-state.sql` ile okunur: kod işlevi bulamazsa eski yolla çalışır ve bunu söylemez. `0020` yeniden koşulursa ara vermeden `0021` → `0022` → `0023` → (yapılmışsa) ikinci adım → (uygulandıysa) `0024` koşulur (`0025` uygulanmışsa `0020`'den hemen sonra `0017` → `0018`, en sonda `0025` de); `0023` dönene kadar bağlantılar 503 verir. Kapatma anahtarı: `data-request-completion.md`.
- **Ziyaret raporunun erişimi (YL-052g, migration `0024`):** `visit-report.ts` toplamları yalnız `visit_totals(gün)` işlevinden, sayım rolüyle (`YULA_COUNT_DATABASE_URL`) okur: gün, olay, ürün, ziyaret, ileti; en çok 30 gün. Hiçbir giriş `attributions` satırı okuyamaz. İşlev satırların bir bölümünü göremeyecek olursa küçük sayı yerine 42501 verir. Ziyaret sayımı açılmadan önce uygulanır; site çalışırken uygulanabilir. `0020` yeniden koşulursa en son `0024` de koşulur. Geri alma başlığındadır (üç satır), yalnız rapor durur. Ayrıntı: `visit-count.md`.
- **Sayım girişi ve günlük sınır (YL-092, migration `0027`):** ziyaret ve hız sayımı kendi girişiyle yazar (`YULA_TALLY_DATABASE_URL`, en çok 8 bağlantı); form rolü artık sayamaz, form girişine geri dönüş yoktur. Adres yoksa yalnız sayım kapalıdır (503 `no_counting_login`). Günde en çok 20.000 satır saklanır, sonrası sessizce düşer; rapor o gün için "full from" yazar. `0020` ya da `0022` yeniden koşulursa en son `0027` de koşulur. `0027`'den eski bir site sürümü sayamaz, formları etkilenmez. Ayrıntı: `visit-count.md`.
- **Bağlantı anahtarı (YL-063):** doğrulama bağlantısı artık talebin adresine bağlıdır. YL-092'den beri bağlantı, talebin anahtarıyla mühürlüdür: anahtar ne geçerli ne de `PREVIOUS` ise gönderilmiş bağlantı da çalışmaz. Eski biçimle kuyrukta bekleyen posta yalnız anahtarı `DATA_REQUEST_TOKEN_PREVIOUS_*` iken gider; yoksa bekler, `/api/mail` 503 ve `blocked` verir, on böyle satır yeni postaları da durdurur. Bu yüzden bu sürümle aynı yayında yeni bir `DATA_REQUEST_TOKEN_CURRENT_*` anahtarı konur, eskisi `PREVIOUS` olur; yalnız form kapalıysa ve `event_outbox` içinde gönderilmemiş `data_request_verification` satırı yoksa gerekmez. `PREVIOUS`, o anahtarla bekleyen satır kalmayınca ve son postanın üstünden 24 saat geçince kaldırılır. Eski sürüme dönmeden önce form kapatılır ve kuyruk boşaltılır: eski kod yeni biçimdeki postayı gönderemez.
- **Kapatılan veri talebinin kanıtı (YL-063, migration `0025`, `data_request_proofs`):** talep kapanınca veritabanı yalnız talep numarasını, günü ve sonucu (sabit listeden bir sözcük) yazar; ad, adres, metin yoktur. Tablo olmadan site eskisi gibi çalışır. `purge_expired()` ve iki görünüm onuncu hedefi kazanır; `/api/purge` kendi adımında siler (yanıtta `requestProofs`; tablo yoksa `null`). Ömür 3 yıl, daha yenisini veritabanı sildirmez. Yalnız `0022`'ye ihtiyaç duyar; `0023` ve `0024` olsa da olmasa da çalışır. `0025`'ten sonra `0021` ve `0022` kendini reddeder; `0017` ya da `0018` yeniden koşulursa hemen ardından sırayla `0021`, `0022`, `0025` koşulur. `0020` yeniden koşulursa: `0020` → `0017` → `0018` → `0021` → `0022` → `0023` → (yapılmışsa) ikinci adım → `0024` → `0025` (uygulanmış olanlar, ara vermeden). Tablo asla `CASCADE` ile silinmez. Ayrıntı: `data-request-proof.md`.
- **Dar yetkiler (YL-061g, migration `0020`):** `0020` yalnız yetki alır ya da daraltır, satır değiştirmez. Posta rolü bekleyen bir talebin anahtarını değiştiremez ve süresini uzatamaz; form rolü talebi ancak doğrulama postası gittikten sonra doğrulanmış yapabilir ve süren bir sayacı geri alamaz; silme rolü `attributions`, `leads`, `event_outbox` ve `data_requests` tablolarında yalnız süresi dolmuş satırı silebilir. Kurallar rol adından bağımsızdır; yalnız süper kullanıcı (elle onarım) dışarıdadır. Çalışan sitenin tablolarını kısa süre kilitler: 400 ms içinde kilit alamazsa hiçbir şey değiştirmeden durur, yeniden koşulur. Site sunucusunun saati veritabanından 15 dakikadan çok ilerideyse form kaydı 42501 ile reddedilir. Açık kalanlar ve gereken kural: `tests/helpers/db-role-matrix.ts`, `STILL_OPEN`. Geri alma `0020` başlığındadır. `0020`'den sonra `0019` koşulmaz (kendini reddeder).
- **Silmenin koruduğu istek:** doğrulanmış ve tamamlanmamış istek, açılışından 90 gün sonrasına kadar silinmez. **Yasal istisna için ayrı bir işaret yoktur** (tabloda sütun yok): 90 günü aşması gereken bir istek bugün korunamaz. Bu YL-053'ün konusudur; kapanmadan silme açılmaz.
- **Canlı durum okuma (hiçbir migration canlıya uygulanmadan ÖNCE bir kez, ana hesapta):** `db/operations/read-live-state.sql` hangi migration dosyalarının veritabanında zaten uygulanmış olduğunu söyler; hiçbir şey yazmaz.
  1. Bağlantı adresi yalnız o terminalde durur; komut satırına, geçmişe, sohbete ya da nota YAZILMAZ: ya `read -rs DATABASE_URL; export DATABASE_URL` ile gizli girilir (iş bitince `unset DATABASE_URL`) ya da değer `PGSERVICE` ile adlandırılmış bir bağlantı tanımında tutulur (`psql service=<ad>`; değer buraya yazılmaz). Depo kökünden, başka migration koşmuyorken: `PGOPTIONS='-c search_path=<şema>' psql "$DATABASE_URL" --no-psqlrc --file db/operations/read-live-state.sql` (`<şema>` = migration'ların uygulandığı şema; tablo sahibi/migration rolüyle koş, defter satırını yalnız o okuyabilir; bağlantı havuzu `PGOPTIONS`'u reddederse doğrudan bağlantıyı kullan).
  2. **DUR kuralı (her koşudan sonra ilk bakılan):** 0. satırda `şema=(yok)` görürsen, ya da `(izin listesi)` satırı "attributions_event_name_check yok" diyorsa ve bunu beklemiyorsan, sonucu KULLANMA: yanlış ya da olmayan şemada bütün dosyalar sessizce "uygulanmamış" çıkar. Hiçbir şey uygulamadan Yönetim'e yaz.
  3. Yalnız katalog ve değişiklik defteri (`yulalab_migration_ledger`: kimlik ve UTC zamanı) okunur; form, istek ya da olay satırı OKUNMAZ; çıktıda adres, ref ya da anahtar yoktur. Tek işlem `READ ONLY`'dir, sonunda `ROLLBACK`.
  4. Çıktı tek tablodur (`sira, migration, durum, dayanak`): adı `.sql` ile biten satırlar migration dosyaları (sıra `migration-order.json` ile aynı), `(ortam)` veritabanı adı, şema, sunucu sürümü, `(izin listesi)` olay izin listesinin içeriği, `(defter)` defter satırları, `(uyarı)` yalnız varsa uyarı.
  5. `durum`: **uygulanmış** (dosyanın bıraktığı bütün izler var) · **uygulanmamış** (hiçbiri yok) · **belirsiz** (kısmen var ya da dosya kendi izini bırakmaz). `dayanak` kaç iz bulunduğunu ve hangilerinin eksik olduğunu yazar. `0004_studio_qualified_event` kendi izini bırakmaz (listesi 0001 ile aynıdır, 0005/0006 yeniden yazar): tablo varsa hep **belirsiz**, bu normaldir ve zararsızdır.
  6. `(uyarı)` satırı çıkarsa anonim olay izin listesi daralmıştır (0006'dan sonra eski bir 0004/0005 koşmuş olabilir): hiçbir şey uygulamadan Yönetim'e ilet. Çıktıyı (adres içermez) Yönetim'e yapıştır; sıradaki uygulama o çıktıya göre seçilir (`apply-*` betikleri yine kurucu kapısıdır).
- **KURUCU SÖZÜ GEREKENLER (canlı veride geri alınamaz silme):** (1) `purge-db` **gerçek koşusu** (`dry_run=false`, `confirm=purge-expired`); (2) **`CRON_SECRET` girişi**: girildiği an `purge-daily` her gün canlı veriden saklama süresi dolanları silmeye başlar. Önce yalnız **sayım** (`purge-count.yml` yeşil, sonra `scripts/ops/purge-count-report.ts`; `YULA_COUNT_DATABASE_URL`, silme yetkisiz rol) kurucuya gösterilir ("şu kadar satır silinecek"); kurucu kendi sözüyle onaylamadan gerçek koşu ve silme sırrı (`YULA_PURGE_DATABASE_URL`) ile `CRON_SECRET` girişi yapılmaz. **`purge-db.yml`'in `dry_run=true` koşusu sayım yolu DEĞİLDİR:** silme yetkili sırrı ister; kurucuya onunla "kuru koşu" yaptırılmaz.

**İlk girilecek sır: YALNIZ sayım sırrı (silme yetkisiz) — kurucu adım sırası.** Bu sıra dışına çıkılmaz:
0. **Önce yalnız adlara bakmak (kurucu):** Netlify → yulalab sitesi → Site configuration → Environment variables sayfasında yalnız değişken ADLARI okunur (değere tıklanmaz, değer açılmaz/kopyalanmaz; bir araçla değişken listelemek yapılmaz, çünkü araçlar değeri de döndürür). Soru: listede `CRON_SECRET` var mı? Bugünkü bilgi: **doğrulanmadı** (§9 md.8).
   - **Yoksa:** otomatik silme kapalıdır; 1. adımdan sürülür.
   - **Varsa:** günlük otomatik silme (`purge-daily`) şimdiden çalışıyor olabilir. Önce zamanlı silme işlevinin son koşu kaydı okunur (Netlify → Logs → Functions → `purge-daily`: son çalışma zamanı ve sonucu; site kapalıysa koşu da yoktur). Sonuç Orchestration'a iletilir; **sayım sırrına bu değerlendirilmeden geçilmez.** Silmeyi durdurma yolu (değişkeni kaldırmak ya da işlevi kapatmak) ayrı karar olarak sunulur; kurucu kendiliğinden bir şey silmez.
1. **Önkoşul (Yönetim/Altyapı):** sayım iş akışı (`purge-count.yml`) ve bu belge `main`'de. Canlı veritabanına migration'lar tek seferde, sırayla ve yalnız son hâlleriyle uygulanır: 0004 → 0007 → 0008 → 0009 → 0010 → 0011 → 0012 → 0013 (0004 yeniden koşulmaz; `0013` olmadan silme açılmaz: 90 günlük sınır ondadır; sonraki dosyalar kanonik sıradadır). 0004_studio_qualified_event, 0005 ve 0006 bu listede yoktur; canlı durum okunmadan uygulanmaz; kanonik sıra `db/operations/migration-order.json`. Veritabanı yönetici erişimi kurucudadır; bu adım veri silmez. Uygulama sırasında "40P01 deadlock detected" hatası gelirse (sunucunun arka plandaki `ANALYZE` işi katalog kilitleriyle çakışmıştır) işlem bütünüyle geri alınır, hiçbir iz bırakmaz; günlük okunduktan sonra aynı betik bir kez elle yeniden çalıştırılır.
2. **Kurucu — kurulum:** `db/operations/apply-0008-purge-count-view.sql` dosyasının başlığındaki komutlarla iki rolü açar (görünüm sahibi NOLOGIN; sayım rolü yalnız okur) ve dosyayı çalıştırır. Sayım rolüne şemada CREATE hakkı verilmez; PostgreSQL 15 öncesinde `public` şemada PUBLIC'in varsayılan CREATE hakkı sayım rolüne geçer (GÜVENLİK notu N-1; üretim sürümü ve şeması doğrulanmadı). Bu yüzden dosyayı çalıştırmadan ÖNCE şu **ön kontrol** yapılır:
   - **2a. Salt-okur ön kontrol** (hiçbir şeyi değiştirmez): `SELECT has_schema_privilege('public', '<şema>', 'CREATE');` (`<şema>`: kurulumda `target_schema` olarak verilen şema; `'public'` buradaki rol adıdır, PUBLIC sözde rolünü sorar).
   - **`false` dönerse:** yapılacak bir şey yok, 2. adıma dön ve dosyayı çalıştır.
   - **`true` dönerse:** PUBLIC bu şemada nesne yaratabiliyor; kurulum sayım rolünün CREATE hakkı olduğu için reddedilir. Önce başka bir rolün buna dayanmadığı bilinmeli (bilinmiyorsa Yönetim/Altyapı'ya sorulur), sonra **2b:** `REVOKE CREATE ON SCHEMA <şema> FROM PUBLIC;`. **Bu adım yetki değiştirir, veri silmez.** Geri dönüş (gerekirse): `GRANT CREATE ON SCHEMA <şema> TO PUBLIC;` (`<şema>`: 2a'da kontrol ettiğin şema; düz `public` yazılmaz, kontrol hangi şemadaysa o). 2b'den sonra 2a yeniden çalıştırılır, `false` görülünce dosya çalıştırılır. **2b'den sonra 2a yine `true` dönerse DUR:** başka REVOKE ya da rol değişikliği yapılmaz, durum Yönetim'e iletilir.
   - Kurulum yine de "the count role must not hold CREATE on the schema" hatasıyla reddedilirse: hak başka bir yoldan gelmektedir (açık izin ya da üye olunan bir rol); kurulum durur, sonuç Yönetim'e iletilir, rol hakları kendiliğinden değiştirilmez.
3. **Kurucu — adres:** panelden **sayım rolünün** bağlantı adresini alır. Adres bir sırdır: kimseye gösterilmez, sohbete/nota/PR'a yazılmaz.
4. **Kurucu — GitHub'a giriş (tek sır):** `yulalab-web` → Settings → Secrets and variables → Actions → New repository secret → ad **`YULA_COUNT_DATABASE_URL`**, değer 3. adımdaki adres; `postgres://` ya da `postgresql://` ile başlar, soru işareti ve sonrası yazılmaz (parolanın içindeki soru işareti `%3F` yazılır), yoksa iş kırmızı biter. Aynı yerde Variables sekmesine `YULA_DATABASE_SCHEMA` (sır değil, sitenin şema adı; boşsa iş `public` şemasına bakar ve kırmızı biter).
5. **Bu aşamada GİRİLMEZ:** `YULA_PURGE_DATABASE_URL` (silme yetkili) ve `CRON_SECRET` (girildiği an günlük silme başlar). Bunlar yalnız kurucunun kendi sözüyle verdiği gerçek silme kararından sonra, ayrı bir adımda girilir (silme sırrı yalnız `purge-prod` ortamının ortam sırrı olarak girilir; iş akışı bu ortama bağlıdır, her koşu kurucu onayı bekler).
6. **Sayım:** Actions → sol listeden **"Check that expired data can be counted (manual, read-only)"** (dosya adı `purge-count.yml`; GitHub listede dosya adını değil bu adı gösterir) → Run workflow (Yönetim ya da Orchestration de başlatabilir). **"Purge expired data (manual)" (`purge-db.yml`) bu adımda SEÇİLMEZ ve tıklanmaz:** adı buna çok benzer, silme yetkili sırrı ister; yeşil bitmesi bile sayım yapıldığı anlamına gelmez. Bu iş yalnız her tablonun sayılabildiğini söyler, silme seçeneği yoktur. Yeşilse sayılar kendi bilgisayarında `scripts/ops/purge-count-report.ts` ile alınır ([`purge-count.md`](purge-count.md)) ve kurucuya gösterilir; herkese açık bir yere yazılmaz. Sır yoksa iş "purge-count cannot count" ile KIRMIZI biter (YENİ-31); kırmızı koşu sıfır demek değildir.
7. **Gerçek silme** ancak kurucunun kendi yazdığı sözle (yukarıdaki kapı); bu adım listesi onu kapsamaz.
- `callCronRoute` sonuçları: `ok` (200) · `skipped` (`CRON_SECRET`/`URL` yok) · `unauthorized` (401: işlev ve rota arasında `CRON_SECRET` farklı) · `alarm` (başka HTTP kodu) · `error` (ağ/zaman aşımı, 25 sn). Sonuç Netlify işlev günlüğüne yazılır. **İşlevin kendi yanıtı:** `purge-daily` başarısızlıkta (`alarm`, `unauthorized`, `error`) **500** döner, `ok` ve `skipped` **200** kalır. `mail-drain` yalnız `unauthorized`'da **500** döner; `alarm` ve `error` bilerek **200** kalır. Gerekçe: Netlify zamanlı işlev 500 döndürürse yeniden çalıştırır mı, belgede **yazılı değildir** (2022 topluluk yanıtı "iki kez daha dener" diyor; **doğrulanmadı**). Purge'de yeniden çalışma zararsızdır (ikinci koşu yarım kalanı tamamlar ve arada süresi dolanları siler; çift silme yoktur). Mail'de yeniden çalışma bir makbuzu ikinci kez gönderebilir ya da `MAX_ATTEMPTS` (5) hakkını saatler yerine dakikalarda tüketip satırı kalıcı "ölü" yapabilir; 401'de rota hiçbir iş yapmadan reddettiği için bu risk yoktur. Yanıt gövdesi yalnız sabit sonuç sözcüğüdür (`ok`, `skipped`, `alarm`, `unauthorized`, `error`); sır, rota gövdesi ya da hata metni içermez. Posta tarafının `alarm`/`error` durumları ayrı bir veritabanı nabız izleyicisiyle yakalanacaktır (B/C, **henüz yok**; sıra: yazma izni sonrası). Netlify panelinin 500'ü e-posta/bildirime çevirip çevirmediği **doğrulanmadı** (panel kurucu işi).

**Belirti → teşhis → eylem:**

| Belirti | Olası neden | Eylem |
|---|---|---|
| Lead var, mail yok / Upptime yeşil | `CRON_SECRET` yok → `skipped`; `main`'de `LEADS_ENABLED` ≠ 1 (kasıtlı kapı); posta günlük tavanı (§7) | Netlify işlev günlüğünde son `cron /api/mail:` satırını oku; `skipped` ise ortam değişkeni ADININ var olduğunu kurucu panelden doğrular (değer okunmaz). Canlı sürümde `LEADS_ENABLED` kapısı yoktur: `skipped` yalnız `CRON_SECRET`/`URL` eksikliğinden olur |
| `cron /api/mail: 401` | `CRON_SECRET` işlev ve rota ortamında farklı | Kurucu değeri iki yerde aynı yapar (değer sohbete/nota/PR'a yazılmaz); bir sonraki turu bekle (`main`: saatlik, canlı sürüm: 15 dk) |
| `status 5xx` / `request failed` | Site kapalı (§2/§4), veritabanı bağlantısı, zaman aşımı | §4 ile birlikte bak; veritabanı için sağlayıcı paneli (kurucu) |
| Lead sayısı artıyor ama bildirim gelmiyor | Posta günlük tavanı doldu ya da işçi çalışmıyor | §7 ve işlev günlüğü |
| `purge-db` "atla" ile yeşil (`main`) | Sır yok (etkinleştirme öncesi beklenen) | Hata değil; etkinleştirme sonrasında "atla" **hata sayılır** |
| `purge-db` kırmızı (`main`) | `schema` adı geçersiz, `confirm` yanlış, veritabanı reddetti (işlev yok, izin yok, süre sınırı) ya da yanıt yok | İş akışı çıktısını oku: "refused" = hiçbir şey silinmedi; "NOT known" = gerçek koşunun silip silmediği bilinmiyor, önce `scripts/ops/purge-count-report.ts` ile yeniden say; veritabanının iletisi bilerek gösterilmez, haklar `db/operations/read-effective-rights.sql` ile okunur; 0007'yi yeniden uygulamak (idempotent) gerekebilir; **0010 uygulanmışsa 0007/0008/0009 yeniden koşulmaz (eski `purge_expired()` gövdesini geri getirir), yerine 0010 yeniden uygulanır; 0012 ya da 0013 uygulanmışsa 0010 ve 0012 de yeniden koşulmaz, yalnız 0013 uygulanır (90 günlük sınır); 0017 uygulanmışsa yalnız 0017 ve ardından 0018, uygulanmışsa 0021, 0022 ve 0025 de (0013 gönderilmekte olan postayı silen işlevi geri getirir)** (migration kurucu kapısı). **Gerçek koşu kurucu sözü olmadan yeniden denenmez** |
| 0004 yeniden uygulandı → purge çalışmıyor (`main`) | `REVOKE ALL ON ALL FUNCTIONS` purge rolünün EXECUTE'unu aldı. Not: 0008 uygulandıktan sonra 0004 kendi son kontrolünde reddeder (0008'in eklediği dört politikayı görür) | 0010 uygulanmamışsa 0007'yi yeniden uygula (başlığında yazılı); **0010 uygulanmışsa 0010'u yeniden uygula** (0007/0008/0009 yeniden koşulmaz); **0012 ya da 0013 uygulanmışsa yalnız 0013'ü uygula** (0010 ve 0012 yeniden koşulmaz: 90 günlük sınırı kaldırırlar); **0017 uygulanmışsa önce 0013 (EXECUTE'u geri verir), hemen ardından 0017 ve 0018, uygulanmışsa 0021, 0022 ve 0025** (bunlar EXECUTE vermez, EXECUTE yoksa kendini reddeder); aralarında silme koşulmaz |

**Kalan boşluklar (öneri işler):**
1. Zamanlı işlev hatalarını bildirim kanalına bağlamak. **Kısmen kapandı (A):** `purge-daily` başarısızlıkta 500 döner; `mail-drain` yalnız 401'de 500 döner (yukarıdaki gerekçe). Upptime adresleri yalnız sayfa/kayıt dosyasıdır; herkese açık `/api/health` yalnız kodun çalıştığını söyler (taşınmayla listeye eklenir, §6b), işlerin yaşını herkese söyleyen bir adres **bilerek yoktur**. Kalan: (B) rotaların bitişte yazdığı ek (additive) nabız tablosu + yalnız SELECT'li görünüm; (C) `cron-watch.yml`: görünümü salt-okur rolle okuyup bayat işte `cron-alarm` etiketli `gh issue` açar/günceller. Depo herkese açıktır ve Actions koşar; (C) **yalnız kurucunun rol + Actions sırrı + migration uygulaması adımıyla** etkinleşir, sır yoksa "atla" ile yeşil biter. Netlify panelinde bildirim kurulu mu: **doğrulanmadı**.
2. Etkinleştirmeden sonra `purge-daily` zamanlamasını kaldırmak (`netlify-contract.py` `SCHEDULED` ile birlikte, küçük PR).
3. (Kapandı: ara yayın dalı kalktığı için saatlik/`LEADS_ENABLED` kapılı `mail-drain` ve `purge-db`/0007 başka dala taşınmaz; ikisi de `main`'dedir.)
4. `purge-db` için zamanlama yalnız Actions politikasına uygun olduğunda ve herkese açık geçmişte sır taraması kanıtı varken; silme sırrı (`YULA_PURGE_DATABASE_URL`) girişi ve gerçek silme kurucu sözüdür (ilk girilecek sır silme yetkisiz sayım sırrıdır, §6).

---

## 6b. Cloudflare switch: post-switch checks and the mail scheduler (WEB-007, YENI-25)

The order of the day, the list of settings, all old triggers and the stop rules: [`cut-over.md`](cut-over.md). This section
holds the details of two of its steps. Rollback rehearsal and DNS return: [`cloudflare-rollback.md`](cloudflare-rollback.md).

**URL matrix check.** `node scripts/verify-switch.mjs <origin> [--expect-sha <40-hex> [--settle [--old-host-minutes <n>]]] [--turkish-root]` sends one GET per path
(no redirect followed, no credentials) and prints one row per path; exit 0 only when every row matches, 3 when an answer came from the old host (not with `--turkish-root`). Rows:
`/`, the 13 prefixed locale homes, the 7 product pages in `tr` and `en`, `/en` and `/en/support` (307 to the English address), `/accessibility`, the redirects
`/delete-account/braavolabs` (308 to Braavolabs), `/case-studies` (307 to `/lab`) and `/projects/burunfarki`
(308 to `/projects`; the Burun Farki showcase is gone), `/.well-known/security.txt` (contact line),
`/robots.txt`, `/sitemap.xml` (no `burunfarki`), `/api/health`, `/version.json` (SHA); on pages and
`/api/health` also HSTS, CSP, nosniff, Referrer-Policy, Permissions-Policy and CORP where `next.config.mjs`
sends it. On every page, `/contact` and `/privacy` among them, nothing that a provider adds on the way (page counter, hidden mail
addresses, script loader; the list is `PROVIDER_MARKS`), and `/robots.txt` equals our own text to the letter. On our own names only:
`http://` answers 301 or 308 to the same path and query on https, in one step (`/` and one product page); on `www` a step straight to
the root is right too. These rows depend on settings of the zone ("Always Use HTTPS" on; Email Address Obfuscation, Web Analytics,
Rocket Loader and a managed `robots.txt` off): when only they are red the script says so, the setting is put right and the script asked
again; no way back. Headers that the provider adds by itself (`speculation-rules`, `nel`, `report-to`) are said in a `NOTE` line, not red. Our content policy does not replace the check: it stops a script from another host, but not one that a provider
serves from our own address or writes into the page. **Once the redirect rule for `www` stands:**
`node scripts/verify-switch.mjs https://www.yulalab.com --leads-to-root` (https and http, first page and a product page with a query,
each 301 or 308 to the root in one step). Each expectation is copied from an existing test; `tests/verify-switch.test.ts` fails if one drifts.
**A version from before YL-LANG (2026-12-25)**, after a rollback or a DNS return to the old host: add `--turkish-root`. There `/` is Turkish and English lies under `/en`;
without the option a healthy old version looks broken. The commit in `/version.json` tells which one answers. With the option the check is
also red while this tree answers `/en` with 308: set `ENGLISH_PREFIX_STATUS` back to 307 first; browsers that have had the 308 keep it.

**The short-link site, before and after its move.** Before: `node scripts/verify-links-move.mjs read https://links.yulalab.com <list.json>` writes what
the old host answers (first page, files, every short link, app link files, removed addresses, headers, http) into a file; it writes nothing
when another host answered. After: `node scripts/verify-links-move.mjs compare https://links.yulalab.com <list.json> --release <checkout of the version served> --wait-minutes <n>`
prints the planned changes (`PLANNED`) and every other difference (`DIFFERENT`). It waits for the old host and for a name without an answer, and counts from the third
minute after them: two runs in a row without a difference, or one address that differs twice. Exit 0 the same, 1 different, 3 the old host still answers from here, 64 a wrong argument or file (nothing was asked). GET and HEAD only.

**Checklist (operator; the manual rows are ticked by hand):**
1. Before the switch, against the preview: `node scripts/verify-switch.mjs https://yulalab-web-preview.kocakmkaan.workers.dev --expect-sha <commit of the preview build>` (the commit is on the Workers Builds row in the dashboard). Without `--expect-sha` the script only checks that `/version.json` and `/api/health` name the same commit (or null). Known differences are written down before the "go".
2. Right after the DNS change, against the live host from two networks (mobile data and a fixed line):
   `node scripts/verify-switch.mjs https://yulalab.com --expect-sha <commit of the switch build> --settle --old-host-minutes <the old record's time in minutes, plus 15>`. Also
   `curl -sI https://yulalab.com/` shows Cloudflare (`server: cloudflare`), not Netlify.
   For about two minutes after a change single addresses may still answer from the old build: `--settle`
   waits for them, counts from the third minute and is green after two clean runs in a row. Never go back for one old
   answer before that. A 5xx of the new host, no answer or another site is red at once. Answers of the old host
   (known by their headers, a 5xx too) are waited out for the given minutes; with that option a name that does not resolve is waited out for the same minutes and is red only after them (a resolver may keep "no such record" for up to half an hour), while a refused connection, a bad certificate or a host that does not answer in time is red in the second run in a row (once the count has begun, one such run is waited out and the next is red); exit 3 means "not decided from this network", never
   "go back". When it ends red: from the first move until the forms open [`plainer-version.md`](plainer-version.md), without any DNS return; later first a Workers rollback, then if needed the DNS return (`cloudflare-rollback.md` sections 1 and 3).
3. Mail out (manual): with forms open, one test request produces its receipt mail within about 5 minutes (the
   mail trigger below), and the `Mail drain` backup run (Run workflow) is green.
4. Mail in (manual): a mail to `support@yulalab.com` arrives (MX records must not change with the switch).
5. Uptime alarm (manual): add `https://yulalab.com/api/health` to the list of the status repository. The pages are ready files and
   stay up when the Worker is blocked or broken, so without this address that alarm stays silent. The status page shows every address up after the switch, and one
   deliberately opened test issue reaches the founder (section 4).
6. 72 h watch (manual): twice a day for three days, the verify-switch table, the `yulalab-mail-trigger`
   Worker logs and the `Mail drain` backup runs, the
   Cloudflare Worker errors (Workers & Pages > Observability; error 1102 means the CPU limit) and the
   Upptime issues. After 72 h without a red row, the Netlify warm standby may be retired (founder decision).

**Mail trigger after the switch (YENI-25, YL-061a).** The primary is the Cloudflare Worker
`workers/mail-trigger` (every 5 minutes; founder steps, verify and turn-off in `mail-trigger.md`).
`.github/workflows/mail-drain.yml` below is its backup: every 6 hours (`17 */6 * * *`) plus manual dispatch,
`GET /api/mail` with
`Authorization: Bearer <MAIL_CRON_SECRET>` (never `CRON_SECRET`; the route accepts only `MAIL_CRON_SECRET` once it
is set on the host), one run at a time, no token permissions, no action. Until both the Actions secret
`MAIL_CRON_SECRET` and the Actions variable `YULA_MAIL_DRAIN_BASE_URL` (the origin, `https://host`) exist,
every run ends green with "skipped" and sends nothing; the same holds while the Actions variable
`YULA_LEADS_ENABLED` is not exactly `1` (forms closed, like `mailDrainEnabled` on Netlify). With them, 200 is green and every other answer is red
(401: the secret differs from the host; 503: skipped, blocked, failed or dead rows, or no database). GitHub
does not re-run a failed scheduled run, so red cannot send a receipt twice; GitHub may delay or drop scheduled
runs under load (documented by GitHub; the drain is a safety net, not a timer).

Order at the switch (the Worker and the backup may overlap only once YL-061c's drain lease (migration 0014) is live on the host;
a second drain then answers `busy`, `mail-recovery.md`):
1. Until the switch the Netlify function stays the live scheduler. Do NOT enter the three GitHub values or
   open the `yulalab-mail-trigger` Worker yet.
2. The Netlify site stays as a standby without `LEADS_ENABLED` and without new builds; its functions are not removed on the
   day. They call the main address, which is the new site after the switch, so the new site gets a **new**
   `MAIL_CRON_SECRET` that Netlify never holds (`cut-over.md`, "Old triggers").
3. Founder: that new `MAIL_CRON_SECRET` on the site Worker (secret, before the DNS switch); after it the same value on the
   `yulalab-mail-trigger` Worker (`mail-trigger.md` steps 3 and 4) and the same value as
   the GitHub Actions secret `MAIL_CRON_SECRET` (Settings > Secrets and variables > Actions); the variable
   `YULA_MAIL_DRAIN_BASE_URL` = `https://yulalab.com`. The third value, the Actions variable
   `YULA_LEADS_ENABLED` = `1`, is entered only when `LEADS_ENABLED=1` is set on the site Worker (forms open,
   database bound). Until then every run ends green with "skipped" and calls nothing, the same rule as
   the Netlify function's `LEADS_ENABLED` gate; otherwise a closed site would answer 503 on every
   scheduled run and turn it red. When the forms are closed again, delete the variable first and set `LEADS_ENABLED` to `0` on the `yulalab-mail-trigger` Worker.
4. Operator: Actions > "Mail drain (backup, inert until keys)" > Run workflow; green with `GET /api/mail: 200`.

---

## 7. Form kotası

Formlar kötüye kullanım ve kota korumasıyla korunur; ayrıntılar (sınırlar, sayılar, sürümler arası farklar) depo dışındaki iç kayıtta tutulur. Koruma sınırı aşılınca form kullanıcıya `429` döner ve başvuruyu kabul etmez. Bugün bunun için ayrı bir uyarı e-postası yoktur; sinyal kullanıcıdan gelen bildirimler ve Netlify işlev günlüğüdür.

**Müdahale (429 / "formum çalışmıyor"):**
1. Netlify işlev günlüğünde `/api/leads` 429 sayısına bak.
2. Tek kaynaktan mı (aynı IP) çok farklı kaynaktan mı geliyor?
3. Gerçek yoğunluksa koruma sınırlarının değiştirilmesi bir kod değişikliğidir (PR, yönetim kararı).
4. Kullanıcıya dönük "kısa süre sonra tekrar deneyin ya da iletişim adresi" metni içerik ekibinin işi olarak not edilir.
5. Kurucuya sade bildirim: "form geçici olarak yeni başvuru almıyor".

Veri talebi (`/api/data-request`) aynı kaba sahiptir: 429 sayısı için `/api/leads` yanında `/api/data-request` da okunur.

### 7.1 Veri talebi kaynak tavanı

- Kaynak (güvenilir IP) başına veri talebi: saatte 5, **günde 4** (erişim, düzeltme, silme ve bir yeniden deneme). Güvenilir IP yoksa herkes ortak "anonim" kovayı paylaşır (saatte 15, günde 30). Sayaç ham IP tutmaz.
- Günlük tavan UTC gün sınırında (TRT 03:00) tüm sayaçlarla birlikte sıfırlanır. Aşan istek `429` + `contact` + `Retry-After` alır; `Retry-After` aşılan kuralların EN UZUN beklemesidir (günlük kural aşıldıysa gün sonuna dek, 1 saatten uzun olabilir).
- Günlük tavan (4) saatlik tavandan (5) küçüktür: kabul edilen istek sayısını saatlik kural bugün sınırlamaz; saatlik kural yalnız günlük tavan ileride saatlik olanın üstüne çıkarılırsa anlamlıdır. Saatlik kural yine de kalır (reddedilen denemeler de sayılır).
- Aynı çıkış IP'sini paylaşanlar (ofis, kampüs) günde toplam 4 talep gönderebilir; aşan kişi `429` yanıtındaki e-posta yolunu kullanır (kabul edilen bedel). Çok sayıda kaynaktan gelen dağıtık bir sel (≈30 kaynak ve her biri için kanıt çözümü) yaklaşık 24 saat 429 üretebilir: kabul edildi (Orchestration kararı 2026-12-03).
- Bu sınırlar hukuk görüşü değildir; hukuk teyidi alınmadı. Gizlilik ve şartlar metinleri bu işle değişmedi.

### 7.2 Formları açma sırası (sıra dışına çıkılmaz)

`ALTCHA_ENABLED` ve `REQUEST_GATE_ENABLED` yalnız `1`, `0` ya da boş olabilir. Başka her değer (`true`, boşluklu `1`) yapılandırma hatasıdır: formlar kapalı kalır, derleme ve istek günlüğünde `intake switch fault: <ad> must be 1, 0 or empty` yazar (değer yazılmaz). Değer hem derleme hem çalışma zamanı için girilir; düzeltince yeniden dağıtım gerekir.

0. Önkoşul: migration sırası kanonik, `0009`, `0010`, `0011`, `0012` ve `0013` uygulanmış; posta sağlayıcısı, `CRON_SECRET` ve veri talebi anahtarları kurucu tarafından girilmiş; **ALTCHA istemcisi yayında**; `0019` uygulanmış ve `/privacy` 14 dilde formun gönderildiği sayfanın dilinin kaydedildiğini söylüyor (`PRIVACY_NOTICE_LIVE`, `display-and-process-language.md`); `/privacy` 14 dilde veri talebi kaydının süresini söylüyor (30 gün; doğrulanmış ve tamamlanmamış talep en çok 90 gün; `PRIVACY_NOTICE_LIVE`, bkz. `tests/data-request-retention-ceiling.test.ts`). `0018` uygulanmış ve sayaç ile kanıt satırlarını da silen günlük temizlik gerçekten çalışıyor: son zamanlanmış koşunun günlüğünde `request gate purge` satırı var, `overdue` 0 (§6; bugün silme KAPALI). İstemci yoksa `ALTCHA_ENABLED` açılmaz: kanıt gönderemeyen form 403 ile kilitlenir.
1. `ALTCHA_HMAC_KEY` (en az 32 bayt, yalnız kurucu girer), ardından `ALTCHA_ENABLED=1`. Doğrulama: `GET /api/challenge` 200 (503 değil); çözülmüş kanıtla gönderim 2xx, kanıtsız 403.
2. Güvenilir IP doğrulaması, **önizlemede üç bayrak açıkken** (`ALTCHA_ENABLED`, `REQUEST_GATE_ENABLED` ve `LEADS_ENABLED`; kapı kapalıyken sayaç satırı yazılmaz, gönderim de `LEADS_ENABLED` ister), canlı açılıştan önce ve sonra: kapı IP'yi yalnız platformun `context.ip` değerinden alır; istek başlığı güvenilmez. Adresi günlüğe YAZMADAN doğrula:
   - a. Tek ağdan tek test gönderimi yap.
   - b. Veritabanı yöneticisi olarak `SELECT scope, hits FROM request_gate_buckets WHERE window_start > now() - interval '15 minutes' ORDER BY scope;` → beklenen: `*_ip_hour` ve `*_ip_day` satırları hits=1; ağ IPv6 ise ayrıca `*_home_day` ve `*_site_day` satırları hits=1. `*_anon_*` satırı görülürse `context.ip` ulaşmıyor: **DUR, kapıyı ve formu açma.**
   - c. Aynı ağdan, sahte `x-forwarded-for` ve `x-nf-client-connection-ip` başlıklarıyla ikinci gönderim: aynı satırların hits değeri 2 olmalı, yeni satır doğmamalı (doğarsa sahte başlık kazanıyor: DUR).
   - d. Farklı bir ağdan (örn. mobil veri) üçüncü gönderim: `*_ip_*` satır sayısı +1.
   - e. Sonucu (satır sayıları, tarih; adres YOK) kayda yaz. Test gönderimi yalnız önizleme/branch dağıtımında ya da ayrı test veritabanında yapılır; canlıya test satırı yazıp silmek canlı veride silmedir (kurucu sözü).
3. `REQUEST_GATE_ENABLED=1`. Doğrulama: 2.b'yi yeniden koş; sınır aşımı 429 + `contact`.
4. Son olarak `LEADS_ENABLED=1` (yeniden dağıtım gerekir). Bu bayrak lead formunu, `/api/leads`'i ve veri talebi gönderimini AYNI ANDA açar; e-posta doğrulama bağlantısı kolu (`token`) bayraktan bağımsız çalışır.
5. İlk 24 saat 429 oranı izlenir. **Alarm önerisi (karar Orchestration'ındır; bugün ayrı uyarı e-postası yok):** saatlik 429/202 oranı için eşik; kaynak Netlify işlev günlüğü (`/api/data-request` ve `/api/leads` 429 sayısı) ve `request_gate_buckets` `hits` değerleri.
6. Geri alma: `LEADS_ENABLED` boşaltılır (form ve veri talebi gönderimi 503 + e-posta yolu); `REQUEST_GATE_ENABLED` boşaltılırsa yalnız bellek sınırlayıcı kalır (ALTCHA açıkken kabul edilebilir, zayıftır).

---

## 8. Sır sızıntısı (değer YAZILMAZ)

**Sır adları (değer yok):** `YULA_COUNT_DATABASE_URL` (Actions sırrı; **sayım rolü, silme yetkisiz; kurucuya İLK girdirilecek sır**, §6 adım sırası; henüz girilmedi), `CRON_SECRET` (Netlify ortamı; canlı ortamda girili olup olmadığı **doğrulanmadı**, §9 md.8; sayım adımı için girilmez, bu adı kurucu yalnız silme kararından sonra girer), `YULA_PURGE_DATABASE_URL` (`purge-prod` ortam sırrı, **silme yetkili**; henüz girilmedi, yalnız gerçek silme kararından sonra), veritabanı bağlantı sırları, posta sağlayıcı anahtarı, bot doğrulama (Turnstile) anahtarı.

**Kural:** sır görülürse yalnız `dosya:satır` yazılır; değeri hiçbir yere (sohbet, not, PR, issue) konmaz. Sır girmek ya da değiştirmek **kurucunun işidir**.

**Adımlar:**
1. **Kayıt aç:** ne, nerede (yalnız `dosya:satır` ya da panel yeri), ne zaman, kim gördü. Sırrı yeniden kopyalama.
2. **Yetkisiz kullanım şüphesi** → önce erişimi kes: sağlayıcı panelinde ilgili anahtarı/parolayı **kurucu döndürür**. Eski değer geçersiz olunca yenisi yalnız ortamlara (Netlify arayüzü / Actions sırrı) girilir.
3. **Depoya girdiyse:** commit'i silmek yetmez; sızan sır varsayılan olarak "sızdı" kabul edilir: önce döndür, sonra temizle. Depo herkese açık olduğundan tüm geçmiş sır taramasından geçirilir (`gitleaks` dizin + tüm geçmiş). Geçmiş yeniden yazma ve force push yoktur; döndürmek yazmaktan güvenlidir.
4. **`CRON_SECRET` döndürülürse:** işlev ve rota **aynı** değeri görmeli; yoksa `cron … 401` (§6). Döndürme sırasında kısa süre 401 beklenir. **Dikkat:** `CRON_SECRET` ilk kez girildiği an `purge-daily` her gün canlı veriden saklama süresi dolanları silmeye başlar (§6 kurucu kapısı); sır daha önce hiç girilmediyse ilk giriş bir silme başlangıcıdır ve önce `purge-count.yml` sayımı (`YULA_COUNT_DATABASE_URL`, silme yetkisiz; `purge-db` kuru koşusu değil) kurucuya gösterilir.
5. **Veritabanı sırrı:** bağlantı dizesi + rol parolası; sayım rolü (yalnız SELECT), purge rolü (silme yetkili) ile intake/mail rolleri ayrıdır, hangisinin sızdığı sağlayıcıda belirlenir; sızan role bağlı oturumlar kapatılır (kurucu/sağlayıcı paneli).
6. **Kişisel e-posta:** yeni commit'ler yalnız GitHub noreply adresiyle yapılır. Eski geçmişte görünen kişisel adres sır değildir; geçmiş yeniden yazılmaz, yalnız bilgi olarak raporlanır.
7. **Kapanış:** döndürme kanıtı (hangi sır ADI, ne zaman, kim; değer yok) ve olay kaydı yönetim kayıt sistemine yazılır; yeni bir tuzak öğrenildiyse deneyim notu açılır.

---

## 9. Açık / doğrulanmayanlar

1. Netlify "iptal edilen derleme kredi harcamaz": ilk iptalden sonra panelde sayaç kontrol edilir.
2. Dal/önizleme deploy'unun kapalı olduğu ölçülmedi; `ignore-build.sh` onlara bilerek karışmaz.
3. Panel "Publish deploy" geri almasının **belgeye göre 0 kredi ve derlemesiz** olduğu panelde ilk kullanımda doğrulanacak; `ignore` betiğini tetikleyip tetiklemediği belgelenmedi. `89491bf` yayınının kimliği henüz "dönüş noktası" olarak kaydedilmedi.
4. Önizleme/dal deploy kredisi: iki iç kaynak çelişiyor; ölçülmedi (§2).
5. Aylık 300 kredi ve 15 kredi/deploy güncel plan sayfasından bu belge için yeniden okunmadı.
6. Upptime e-posta teslimi; kurucunun GitHub bildirim ayarı.
7. Netlify zamanlı işlev hatalarının harici bildirim kanalına bağlanması (açık iş, §6).
8. `LEADS_ENABLED`'in Netlify Functions kapsamında tanımlı olduğu ve `CRON_SECRET`'in dolu olduğu (okunmadı). Dolu ise günlük silme canlıda zaten açık olabilir (§6): bu yüzden sayım sırrı adımlarından ÖNCE kurucu canlı Netlify ortamında `CRON_SECRET` ADININ var olup olmadığını (değer açılmadan) doğrular: §6 kurucu sırası 0. adım.
9. İstek kapısı ve ALTCHA işinin planlanan kısımları henüz birleşmedi (hangi kısımların kaldığı bu belge için yeniden okunmadı); birleşince §7 güncellenir.
10. `purge-db` ve `purge-count` iş akışları GitHub Actions'ta hiç koşmadı (psql çıktısı ve Actions politikası ilk gerçek tetikte doğrulanacak; ilk tetik `purge-count`).
11. (Kapandı: ara yayın dalından yayın yapılmaz.)
12. `ignore-build.sh`'in Netlify klonunda `git log`/etiketi okuyabilmesi ve `CONTEXT` doluluğu. (Kuru prova 2026-12-02: betik iki yönde doğru karar verdi; gerçek Netlify derleme ortamında ilk üretim derleme logunda doğrulanacak.)
13. Panel erişimi (geri alma, üretim dalı, kilit, kredi okuma) yalnız kurucudadır; ulaşılamazsa yedek yol yok.
14. Mağaza panellerindeki (App Store Connect / Google Play) zorunlu adres listesi §3 tablosuyla karşılaştırılmadı; Motion ailesi eşlemesi doğrulanmadı.
15. Upptime'ın 14 adres listesi (`yulalab-status/.upptimerc.yml`) yerelde yok; `links.yulalab.com`'un listede olup olmadığı doğrulanmadı.
16. `links` sitesinin depo/Netlify proje adı, yayın biçimi ve yayınının kredi harcayıp harcamadığı.
17. §11 kartlarındaki Netlify ekran adları 2026-12-02 itibarıyla bilinen arayüze göre yazıldı, panelde birebir doğrulanmadı; ilk kullanımda kurucu farkı Yönetim'e söyler, kart güncellenir.
18. `89491bf` yayın kimliği kayıtta yok (kurucu okuyacak, §5).

## 10. Bakım

Bu belge şu değişikliklerde birlikte güncellenir: `ignore-build.sh`/`netlify.toml`, zamanlı işlevler, `purge-db.yml`, posta kotası sayıları, durum deposu adresleri, kredi planı, mağaza zorunlu adres tablosu, `links/` yayın biçimi, §11 kartlarının ekran adları. Gözden geçirme: çeyrekte bir ve her büyük mimari değişiklikten (ör. purge etkinleştirme) sonra.

---

## 11. Kurucu kartları (sade dil; 2026-12-06'da kurucuya gidecek panel adımlarının kaynağı)

> Ekran adları Netlify'ın bilinen arayüzüne göre yazıldı; panelde farklı görürseniz bana (Yönetim) söyleyin, kart güncellenir (§9 md.17). Bu kartlardaki hiçbir adım para harcamaz, bir şey silmez ve hiçbir şifre/anahtar yazmanızı istemez.

(Kart A kaldırıldı: üretim dalı değiştirilmeyecek. B ve C'nin harfleri başka yerlerde geçtiği için aynı kaldı.)

### Kart B: Önceki yayına dönmek ve kilitlemek (iki parça)
**B1 · Yayından ÖNCE, bir kez: dönüş noktasını okumak**
1. Netlify'da yulalab sitesi → **Deploys** (Yayınlar) sayfası.
2. Listede kaynağı (Source / commit) **`89491bf`** yazan yayını bulun ve tıklayın.
3. Tarayıcı adres çubuğunun sonundaki uzun harf-rakam kodunu (yayın kimliği) bana yazın. Bu kod şifre değildir. Listede böyle bir yayın göremezseniz bana "göremedim" yazın.

**B2 · Site bozulunca (Yönetim "geri al" dediğinde ya da §5b gece kuralı gereği bildirimi kendiniz görürseniz; karar Orchestration'ındır, size sorulmaz, siz yalnız panelde uygularsınız)**
1. **Deploys** sayfasında dönülecek yayını (ilk yayında `89491bf` kaynaklı olan) tıklayın.
2. **Publish deploy** düğmesine basın ve onaylayın. (Yeni derleme yapmaz, kredi harcamaz, anında dönülür; ilk kullanımda sonucu doğrulayacağız.)
3. Hemen ardından **Lock publishing** (otomatik yayını durdur; ekranda **Stop auto publishing** ya da "Lock to stop auto publishing" yazabilir) düğmesine basın. Aksi halde sonraki birleştirme geri almanın üstüne yazar.
4. Bana "geri aldım, kilitledim" yazın.
5. **Kilidi açmak:** düzeltme hazır ve kontrol edilince ben "kilidi aç" yazarım; **Deploys** sayfasında **Unlock publishing** (ya da **Start auto publishing**) düğmesine basın. Ben yazmadan açmayın.

### Kart C: Krediyi okumak ve iki sayıyı iletmek (haftada bir; uyarı gelince her gün)
1. Netlify'da takım adınıza tıklayın → **Billing** (Faturalama) → **Usage** (Kullanım) sayfası (adres: `billing/usage`).
2. İki sayıyı bulun: **Credits available** (kalan kredi) ve bu dönemde **kullanılan** kredi.
3. Bana tek satır yazın: "Kalan X, kullanılan Y". Başka bir şey yapmanız gerekmez.
   **Bu sayfadaki "Upgrade", "Buy credits", "Add-on" gibi satın alma düğmelerine basmayın.** Para harcama kurucu kararıdır ve bu kart yalnız okumak içindir.
4. Site kapanmışsa (503) ek olarak: sitenin üstünde "duraklatıldı/paused" benzeri bir uyarı var mı, onu yazın.
Netlify'dan "kredi azaldı" e-postası gelirse bu kartı o gün yapın.
