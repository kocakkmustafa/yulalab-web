import { contentPage } from "@/components/journey/content";
import { LinkedHeading } from "@/components/journey/LinkedHeading";
import { localeAlternates, type Locale, localePath } from "@/i18n/locales";
import { MOTION_STORE_NAMES, motionPublishedSentence } from "@/data/motion-store-names";
import type { Metadata } from "next";
import { setRequestLocale } from "next-intl/server";
import { useLocale } from "next-intl";
import { Link } from "@/i18n/navigation";
import { EyebrowChip } from "@/components/common/EyebrowChip";
import { WhatChanged } from "@/components/legal/WhatChanged";
import { hostProviders } from "@/lib/host-text";
import { accountName, accountSubject, lastUpdated, legalPage } from "@/lib/legal-text";
import { company, providerLine } from "@/data/company";
import { MOTION_PARENTAL_CONSENT_LIVE } from "@/data/motion-release";
import { withShareCard } from "@/lib/share-card";
import { leadsEnabled } from "@/server/lead-surface";

const { text, nextText, addedText } = legalPage("privacy-motion");

const LAST_UPDATED = lastUpdated("privacy-motion");

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  return withShareCard(locale, {
    title: text(locale, "Gizlilik · Motion uygulamaları", "Privacy · Motion apps"),
    description: text(locale, "Motion ailesinin gizlilik bilgileri ve uygulama/sürüm kapsamı: Choreia, Lissom, Gravita, JabLab ve Ostinato.", "Privacy information and app/version scope for the Motion family: Choreia, Lissom, Gravita, JabLab and Ostinato."),
    alternates: {
      canonical: localePath(locale, "/privacy/motion"),
      languages: localeAlternates("/privacy/motion"),
    },
  });
}

export default async function MotionPrivacyPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  return contentPage(<MotionPrivacy />);
}

function MotionPrivacy() {
  const locale = useLocale();
  /** A row that the published page does not have. */
  const added = (id: Parameters<typeof addedText>[0]) => {
    const row = addedText(id, locale);
    return row && <li>· {row}</li>;
  };
  const processors = addedText("motion.providers", locale);

  return (
    <div className="page-enter">
      <section className="relative pt-32 pb-16 lg:pt-40">
        <div className="max-w-3xl mx-auto px-6 lg:px-10">
          <Link
            href="/privacy"
            className="link-wipe font-mono text-[11px] tracking-widest uppercase text-ink-400"
          >
            <span aria-hidden className="inline-block rtl:-scale-x-100">←</span> {text(locale, "Gizlilik", "Privacy")}
          </Link>

          <EyebrowChip>Motion</EyebrowChip>

          <h1 className="mt-6 font-display font-extrabold text-ink-50 leading-[0.96] tracking-tightest text-[40px] sm:text-[52px] md:text-[60px]">
            {text(locale, "Motion gizlilik bilgileri", "Motion privacy information")}
          </h1>

          <p className="mt-6 font-mono text-[11px] tracking-widest uppercase text-ink-400">
            {text(locale, "Son güncelleme", "Last updated")}: <time dateTime={LAST_UPDATED}>{LAST_UPDATED}</time>
          </p>

          <WhatChanged doc="privacy-motion" />

          <p className="mt-6 text-[15px] leading-[1.6] text-ink-300">
            {text(locale, "Bu politika, aşağıdaki Motion uygulamalarında ortak hesap ve uygulamaya özgü yerel veri kullanımını açıklar:", "This policy describes the shared account and app-specific local data use in the following Motion apps:")}
          </p>
          <ul className="mt-3 space-y-1 text-[15px] leading-[1.6] text-ink-200">
            {MOTION_STORE_NAMES[locale as Locale].map((a) => (
              <li key={a}>· {a}</li>
            ))}
          </ul>
          <p className="mt-3 text-[15px] leading-[1.6] text-ink-300">
            {nextText("motion.scope", locale, motionPublishedSentence(locale))}
          </p>

          <p className="mt-6 text-[15px] leading-[1.6] text-ink-200">
            <a href="#motion-account-deletion" className="link-wipe text-ink-50">
              {accountName(locale, text(locale, "Motion hesabı ve ilişkili veriler için silme talebi", "Request deletion of a Motion account and associated data"))}
            </a>
          </p>

          <div className="mt-14 space-y-10 text-[16px] leading-[1.7] text-ink-300">
            <Section id="account" title={text(locale, "Ortak hesap ve üyelik", "Shared account and membership")}>
              <p>
                {accountName(locale, text(locale, "Motion uygulamaları tek Motion hesabını kullanır. Kayıt, giriş, e-posta doğrulama ve parola kurtarma için e-posta adresiniz ve parolanız Supabase Auth'a gönderilir; isteğe bağlı görünen adınız Motion profilinde saklanır. Rastgele hesap kimliği oturumunuzu ve uygulama erişiminizi ilişkilendirir. Parolayı uygulamanın seans geçmişine kaydetmeyiz. Her kurs ücretsiz derslerle başlar; bazı giriş kursları tamamen ücretsizdir ve hangi derslerin ücretsiz olduğu uygulamada gösterilir. Kalan dersler ve bağımsız pratik App Store ve Google Play üzerinden abonelikle sunulur. Bireysel abonelik yalnız satın alındığı uygulamada geçerlidir; Motion+ yalnız onu sunan Motion uygulamalarında geçerlidir ve Ostinato'da sunulmaz.", "The Motion apps share one Motion account. Your email address and password go to Supabase Auth for sign-up, sign-in, email confirmation and password recovery; an optional display name is stored in your Motion profile. A random account ID links your session and app access. The apps do not put your password in practice history. Each course opens with free lessons, and some introductory courses are entirely free; the app shows which lessons are free. The remaining lessons and independent practice are offered by subscription through the App Store and Google Play. An individual subscription covers its own app; Motion+ applies only in Motion apps that offer it and is not offered in Ostinato."))}{" "}
                {text(locale, "Hesap oluştururken doğum ayınızı ve yılınızı beyan edersiniz (gün sorulmaz); ülkeniz App Store veya Google Play hesabınızın bölgesinden, bu bilgi yoksa cihazınızın bölge ayarından alınır. Bu bilgiler hangi hesap özelliklerinin ve korumaların uygulanacağını belirlemek için hesabınızla birlikte saklanır; doğum ayı ve yılı ilk beyandan sonra yalnız destek üzerinden düzeltilebilir.", "When you create an account you declare your birth month and year (we do not ask for the day); your country is taken from your App Store or Google Play account region, or from your device's region setting if that is not available. These details are stored with your account to decide which account features and protections apply; the birth month and year can be corrected only through support after the first declaration.")}{" "}
                {nextText("motion.ageRange", locale, text(locale, "Apple veya Google mağaza hesabınızdaki bir yaş aralığını uygulamayla paylaşırsa (iOS'ta Declared Age Range, Android'de Play Age Signals), uygulama bunu cihazda beyanınızla karşılaştırır: aralık 13 yaşın altındaysa hesap açılmaz, aralığın üzerindeki bir beyan ise düzeltilmelidir. Aralık yalnız bu kontrol için kullanılır; Motion'a gönderilmez ve saklanmaz.", "If Apple or Google shares an age range from your store account with the app (Declared Age Range on iOS, Play Age Signals on Android), the app compares it with your declaration on the device: an account is not created if the range is under 13, and a declared age above the range must be corrected. The range is used only for this check and is not sent to or stored by Motion."))}
              </p>
              <p className="mt-3">
                {text(locale, "Supabase Auth, parolanızı doğrulamak için bcrypt ile üretilmiş tuzlu bir parola özeti (hash) saklar. Bu kimlik doğrulama kaydı hesabınıza bağlıdır ve hesap girişi ile güvenliği için kullanılır.", "Supabase Auth stores a salted password hash produced with bcrypt to verify your password. This authentication record is linked to your account and used for account sign-in and security.")}
              </p>
            </Section>

            <Section id="legal-basis" title={text(locale, "Neden ve hangi dayanakla işliyoruz", "Why and on what legal basis we process data")}>
              <ul className="space-y-2">
                <li>· {text(locale, "Hesabın açılması, giriş ve Motion uygulamalarında ortak hesap — veriler: e-posta, parola özeti, hesap kimliği, görünen ad. Hukuki sebep: sözleşmenin kurulması ve ifası (KVKK md. 5/2-c; GDPR md. 6/1-b).", "Creating the account, sign-in and the shared account across the Motion apps — data: email, password hash, account ID, display name. Legal basis: entering into and performing the contract (KVKK art. 5(2)(c); GDPR art. 6(1)(b)).")}</li>
                <li>· {text(locale, "Abonelik doğrulama ve deneme hakkı — veriler: mağaza işlem referansları, hak kayıtları, deneme kaydı. Hukuki sebep: sözleşmenin kurulması ve ifası (KVKK md. 5/2-c; GDPR md. 6/1-b).", "Subscription verification and trial eligibility — data: store transaction references, entitlement and trial records. Legal basis: entering into and performing the contract (KVKK art. 5(2)(c); GDPR art. 6(1)(b)).")}</li>
                <li>· {text(locale, "Güvenlik ve teknik işletim — veriler: IP adresi, kullanıcı aracısı, IP'ye dayalı yaklaşık konum, istek kayıtları. Hukuki sebep: hizmet güvenliğine ilişkin meşru menfaat (KVKK md. 5/2-f; GDPR md. 6/1-f).", "Security and technical operation — data: IP address, user agent, IP-based approximate location, request logs. Legal basis: legitimate interest in service security (KVKK art. 5(2)(f); GDPR art. 6(1)(f)).")}</li>
                {added("motion.protectionPurpose")}
                <li>· {text(locale, "Yaş ve ülke beyanı — veriler: doğum ayı ve yılı, ülke. Hesabınızda hangi özelliklerin ve korumaların uygulanacağını belirlemek için işlenir. Hukuki sebep: sözleşmenin kurulması ve ifası (KVKK md. 5/2-c; GDPR md. 6/1-b) ve çocukların korunmasına ilişkin meşru menfaat (KVKK md. 5/2-f; GDPR md. 6/1-f).", "Age and country declaration — data: birth month and year, country. Processed to decide which features and protections apply to your account. Legal basis: entering into and performing the contract (KVKK art. 5(2)(c); GDPR art. 6(1)(b)) and legitimate interest in protecting children (KVKK art. 5(2)(f); GDPR art. 6(1)(f)).")}</li>
                {MOTION_PARENTAL_CONSENT_LIVE && (
                  <li>· {nextText("motion.approvalPurpose", locale, text(locale, "Veli veya vasi onayı — veriler: onay veren kişinin e-posta adresi (yalnız gönderim anında; veritabanımızda tek yönlü özeti), onay durumu ve tarihi.", "Parent or guardian approval — data: the approving person's email address (only while sending; our database keeps a one-way digest), approval status and date."))}</li>
                )}
                <li>· {text(locale, "Destek ve hak başvuruları — veriler: yazışmalar. Hukuki sebep: hukuki yükümlülük ve sözleşmenin ifası (KVKK md. 5/2-ç ve 5/2-c; GDPR md. 6/1-c ve 6/1-b).", "Support and rights requests — data: correspondence. Legal basis: legal obligation and performance of the contract (KVKK art. 5(2)(ç) and 5(2)(c); GDPR art. 6(1)(c) and 6(1)(b)).")}</li>
              </ul>
              <p className="mt-3">
                {text(locale, "Hesap açmak için e-posta, parola, doğum ay/yılı ve ülke gereklidir. Bunları vermezseniz hesap açılamaz, ama uygulamaları misafir olarak cihazınızda kullanabilirsiniz. Meşru menfaate dayanan işlemelere itiraz edebilirsiniz.", "Email, password, birth month/year and country are required to create an account. Without them no account can be created, but you can still use the apps as a guest on your device. You can object to processing based on legitimate interests.")}
              </p>
            </Section>

            <Section id="provider-logs" title={text(locale, "Sağlayıcı günlükleri ve yaklaşık konum", "Provider logs and approximate location")}>
              <p>
                {nextText("motion.logs", locale, text(locale, "Motion hesap hizmetlerine gönderilen istekler, Supabase ve hizmet sağlayıcılarının sakladığı operasyonel günlüklere IP adresi, kullanıcı aracısı (user agent), işletim sistemi, platform ve çalışma ortamı sürümleri ile istek ve kimlik doğrulama olaylarının teknik ayrıntılarını ekleyebilir. Bunlar teknik hizmet bilgileridir; uygulamalar benzersiz bir cihaz kimliği göndermez. Sağlayıcı günlükleri ayrıca IP adresine dayanan yaklaşık ülke, bölge ve şehir bilgisi içerir. Bu konum bilgisi GPS'ten alınmaz ve uygulamalar konum izni istemez.", "Requests to Motion account services can add your IP address, user agent, operating system, platform and runtime versions, and request and authentication metadata to operational logs retained by Supabase and service providers. These are technical service details; the apps do not send a unique device ID. Provider logs also contain approximate country, region and city information based on the IP address. This location does not come from GPS, and the apps do not request location permission."))}
              </p>
              <p className="mt-3">
                {text(locale, "Günlük kayıtları hesap kimliği veya IP adresi üzerinden sizinle ilişkilendirilebilir. Hesap ve sağlayıcı verileri kimlik doğrulama, güvenlik, hizmetin işletilmesi ve teknik sorunların incelenmesi için kullanılır; reklam veya reklam amaçlı takip için kullanılmaz.", "Log records can be associated with you through an account ID or IP address. Account and provider data are used for authentication, security, operating the service and investigating technical issues; they are not used for advertising or advertising tracking.")}{" "}
                {text(locale, "Uygulamalar parola, oturum belirteci veya e-posta içeriğini günlüğe yazmaz. Sağlayıcı günlükleri, ilgili sağlayıcının kendi saklama süresine göre tutulur.", "The apps do not write passwords, session tokens or email contents to logs. Provider logs are kept according to each provider's own retention period.")}
              </p>
            </Section>

            <Section id="purchase-verification" title={text(locale, "Satın alma doğrulaması", "Purchase verification")}>
              <p>
                {nextText("motion.purchases", locale, text(locale, "Abonelikler Apple App Store veya Google Play üzerinden satın alınır; mağaza ürünü ve işlem kanıtı Apple veya Google ile doğrulanır. Bunun için Motion, uygulama kimliği, mağaza, ürün, işlem referansı, üyelik durumu ve bitiş/doğrulama zamanını hesabınızla ilişkili olarak saklar; Google işlem referansı satın alma belirtecini içerebilir. Doğrulama için mağaza sağlayıcısına istek gönderilir. Ödeme kartı bilgilerinizi Motion almaz.", "Subscriptions are purchased through the Apple App Store or Google Play, and the store product and transaction evidence are verified with Apple or Google. For this, Motion stores the app ID, store, product, transaction reference, entitlement status, and expiry/verification times against your account; a Google transaction reference can contain a purchase token. Verification requests go to the store provider. Motion does not receive your payment card details."))}{" "}
                {nextText("motion.storeNotices", locale, text(locale, "Apple ve Google, bir abonelik değiştiğinde (ör. yenileme, iptal veya iade) sunucumuza bildirim gönderir; sunucu bunun üzerine satın almayı mağazayla yeniden doğrular. iOS'ta Motion+ ücretsiz denemesinin sunulup sunulamayacağına karar vermek için uygulama, isteğe App Store uygulama işlem kimliğini ekler; bu kimlik yalnız bu kontrol için kullanılır ve saklanmaz.", "Apple and Google also notify our server when a subscription changes, for example on renewal, cancellation or refund; the server then re-checks the purchase with the store. To decide whether a Motion+ free trial can be offered on iOS, the app sends its App Store app transaction identifier with the request; it is used only for that check and is not stored."))}
              </p>
            </Section>

            <Section id="camera-and-microphone" title={text(locale, "Kamera, mikrofon ve cihazdaki geçmiş", "Camera, microphone and on-device history")}>
              <p>
                {nextText("motion.recording", locale, text(locale, "Bu sürümde kamera koçluğu kapalıdır; kurslar kamera izni gerektirmez. Ostinato'nun gitar ve kulak eğitimi kurslarında ölçülü dersleri siz başlatır ve mikrofon iznini siz verirsiniz. Uygulama, siz çalarken her notayı doğru, farklı nota ya da duyamadım diye; siz alkışlarken her vuruşu zamanında, erken ya da geç, ya da duyamadım diye işaretler. Sonuçta doğru ya da zamanında olanların yüzdesini gösterir. Ölçütü karşılayan bir turla ders geçilmiş sayılır ve sonraki bölüm açılabilir; yüzde yalnız o tur içindir, genel bir ustalık puanı değildir. Mikrofonsuz da çalışabilirsiniz, ama ölçülü dersler geçilmiş sayılmaz ve kursun sonraki bölümleri kilitli kalabilir. Gitarda isteğe bağlı bir tek nota gözlemi de vardır; ders sonucuna sayılmaz. Mikrofon, siz açtığınızda akort ve kurulum için de kullanılır. Ses cihazın belleğinde işlenir ve yüklenmez. Yalnız “Kendi kaydımı dinle”yi açarsanız (varsayılan kapalı) son pratik turunuz, geri dinleyebilmeniz için bu cihazda geçici bir ses dosyası (WAV) olarak saklanır; sonraki tur başlayınca, tur başarısız olur ya da terk edilirse ve dersten çıkınca silinir, çökmeden kalan artık da bir sonraki ders açılışında temizlenir. Dosya cihazdan çıkmaz ve hiçbir zaman yüklenmez. Gözlemi durdurduğunuzda, hesap değiştirdiğinizde ya da ekran veya uygulama arka plana geçtiğinde mikrofon durur; geri dönüşte kendiliğinden başlamaz. Okuma, pratik ve öz bildirimli kurs ilerlemesi kamera beceri puanı değildir. Kurs ilerlemesi ve uygulamanın oluşturduğu çalışma geçmişi yalnız o uygulamanın cihazdaki alanında tutulur; Motion hesabına eşitlenmez. Misafir geçmişi giriş yaptığınızda hesabınıza otomatik taşınmaz. Motion hesap kayıtları Frankfurt'taki Supabase projesinde saklanır; iletimde HTTPS kullanılır. Uygulamalarda reklam veya davranış izleme SDK'sı yoktur.", "Camera coaching is disabled in this release; the courses do not require camera permission. In Ostinato's guitar and ear-training courses, you choose to start the measured lessons and grant microphone permission. While you play, the app marks each note as correct, a different note or could not hear; while you clap, it marks each beat as on time, early or late, or could not hear. The result shows the percentage that was correct or on time. A run that meets the goal counts the lesson as passed and can open what comes next; the percentage is only for that run and is not an overall mastery score. You can also practise without the microphone, but then measured lessons do not count as passed and later parts of the course can stay locked. In guitar there is also an optional single-note observation; it does not count toward a lesson. The microphone is also used for tuning and setup when you start them. Audio is processed in device memory and is not uploaded. Only if you turn on “Listen to my own recording” (off by default), your last practice run is saved as a temporary audio file (WAV) on this device so you can play it back; it is deleted when you start the next run, when a run fails or is abandoned, and when you leave the lesson, and any leftover after a crash is cleared the next time you open a lesson. The file never leaves the device and is never uploaded. The microphone stops when you stop observation, change account, or the screen or app leaves the foreground; returning does not restart it. Reading, practice and self-reported course progress are not a camera skill score. Course progress and practice history created by an app stay in that app's local device storage; they are not synced to your Motion account. Guest history is not automatically moved into an account when you sign in. Motion account records are stored in its Frankfurt Supabase project, with HTTPS in transit. The apps contain no advertising or behavioral tracking SDK."))}
              </p>
            </Section>

            <section id="motion-account-deletion" className="scroll-mt-28">
              <LinkedHeading id="motion-account-deletion-heading" to="motion-account-deletion" className="font-display font-bold text-ink-50 text-[22px] md:text-[24px] mb-3">
                {accountName(locale, text(locale, "Motion hesabını ve verilerini silme", "Delete a Motion account and its data"))}
              </LinkedHeading>
              <p>
                {text(locale, "Herhangi bir Motion uygulamasında Hesap > Hesabı sil yolunu kullanabilirsiniz. Bu işlem ortak hesabı, profili ve sunucudaki abonelik erişim kayıtlarını siler; kullandığınız uygulamanın o hesaba ait yerel geçmişini temizler. Diğer Motion uygulamaları açılıp çevrimiçi silme kaydını denetlediklerinde kendi yerel hesap geçmişlerini temizler. Misafir kayıtları ayrı kalır.", "Use Account > Delete account in any Motion app. This deletes the shared account, profile and server-side entitlement records, then clears that account's local history in the app you used. Other Motion apps clear their own local account history when next opened and able to check the online deletion receipt. Guest records remain separate.")}{" "}
                {accountName(locale, text(locale, "Tek Motion hesabı tüm Motion uygulamalarında ortaktır; silme hepsini birden etkiler. Çevrimdışı bir cihaz, internete bağlanıp uygulamayı açana kadar o hesabın yerel geçmişini tutar ve silme kaydını gördüğünde temizler; silme kanıtı yoksa yerel veriyi silmez.", "One Motion account is shared by all Motion apps, so deletion affects all of them. An offline device keeps that account's local history until it is online and the app is opened; it then clears the history after seeing the deletion receipt and never deletes local data without that proof."))}
              </p>
              <p className="mt-3">
                {accountName(locale, text(locale, "Uygulama elinizde yoksa veya silme işlemi başarısız olursa, aşağıdaki bağlantıdan support@yulalab.com adresine Motion hesabı silme talebi gönderin. Talebi işlemek için hesap e-postanızı ve kullandığınız uygulamayı belirtin; parolanızı göndermeyin.", "If you no longer have the app or deletion fails, use the link below to request deletion from support@yulalab.com. Include your account email and the app you used so we can locate the account; do not send your password."))}
              </p>
              <a
                href={`mailto:support@yulalab.com?subject=${encodeURIComponent(accountSubject("Motion account deletion"))}`}
                className="link-wipe text-ink-50"
              >
                {text(locale, "E-postayla silme talebi gönder", "Email an account deletion request")}
              </a>
              <p className="mt-3">
                {text(locale, "Hesap silmek Apple veya Google aboneliğini iptal etmez; yinelenen ödemeyi durdurmak için aboneliği mağaza hesabınızdan ayrıca iptal edin. Diğer cihazların silmeyi sonradan tanıması için rastgele hesap kimliğinin tek yönlü özeti sunucuda silme kaydı olarak tutulur.", "Deleting the account does not cancel an Apple or Google subscription; cancel it separately in your store account to stop renewal. A one-way digest of the random account ID is retained on the server as a deletion receipt so other devices can recognize deletion on a later launch.")}{" "}
                {nextText("motion.backups", locale, text(locale, "Hesap silindiğinde sunucudaki ürün verileri hemen silinir. Yedekler sağlayıcımızın yedekleme düzenine göre kısa süreyle tutulur; bir yedekten geri dönülürse, o tarihten sonra silinen hesapları yeniden silmeyi amaçlarız.", "When an account is deleted, its product data on the server is deleted immediately. Backups are kept for a short period under our provider's backup schedule; if a backup is ever restored, we aim to delete again the accounts deleted after that point."))}
              </p>
            </section>

            <Section id="not-medical-advice" title={text(locale, "Tıbbi tavsiye değildir", "Not medical advice")}>
              <p>
                {text(locale, "Motion uygulamaları müzik ve hareket pratiği içindir. Tıbbi cihaz değildirler; teşhis koymaz, tedavi önermez, tıbbi tavsiye vermezler. Bir rahatsızlığınız varsa hekiminize danışın.", "The Motion apps are for music and movement practice. They are not medical devices; they do not diagnose, prescribe treatment, or give medical advice. If you have a health condition, consult your doctor.")}
              </p>
            </Section>

            <Section id="minimum-age" title={text(locale, "Gençler ve yaş sınırı", "Teens and minimum age")}>
              <p>
                {nextText("motion.teens", locale, text(locale, "Motion hesabı 13 yaş ve üzeri içindir; 13 yaşından küçükler için hesap açılmaz. Bulunduğunuz ülkenin dijital rıza yaşının altındaysanız (ülkeye göre 13–18), hesap özellikleri bir ebeveyn veya vasinin onayına kadar kısıtlı kalır; bu süre içinde cihazdaki pratik kullanılabilir. 18 yaşından küçük kullanıcılara pazarlama iletisi gönderilmez ve kişiselleştirilmiş reklam gösterilmez; uygulamalarda reklam veya analitik izleme yoktur; ileride ürün analitiği eklenirse 18 yaş altında yalnız açık izinle etkinleşir.", "A Motion account is for people aged 13 and over; no account is created for anyone under 13. If you are below your country's digital consent age (13–18 depending on the country), account features stay limited until a parent or guardian approves; practice on the device remains available meanwhile. Users under 18 receive no marketing messages and no personalised advertising; the apps contain no advertising or analytics tracking, and if product analytics is added later it is enabled for users under 18 only with explicit permission."))}{" "}
                {nextText("motion.minorPurchases", locale, text(locale, "18 yaş altındaki kullanıcıların satın almaları mağazanın aile/ebeveyn denetimlerine tabidir; mağaza bir ebeveynin onayını isteyebilir. Veli onayı gereken hesaplarda hesap özellikleri onaya kadar kapalı kalır.", "Purchases by users under 18 are subject to the store's family and parental controls, which may ask a parent to approve. Where parental approval is required, account features stay closed until it is given."))}
              </p>
            </Section>

            {MOTION_PARENTAL_CONSENT_LIVE && (
              <Section id="parental-approval" title={text(locale, "Veli veya vasi onayı", "Parent or guardian approval")}>
                <p data-motion-parental-approval>
                  {nextText("motion.approval", locale, text(locale, "Onay gereken gençler, ebeveyn veya vasilerinin e-posta adresini girer. Bu adrese bir onay bağlantısı gönderilir; 10 dakika sonra yeni bağlantı istenebilir ve günde en fazla 5 bağlantı gönderilir. Adresin kendisi veritabanımızda saklanmaz, yalnız tek yönlü özeti (tekrarlanan istekleri sınırlamak için) tutulur; ancak gönderilen onay e-postasının bir kopyası, adres ve bağlantı dahil, e-posta hesabımızın gönderilmiş postalar klasöründe kalır. Bağlantı 7 gün geçerlidir ve onay sayfasında gencin e-posta adresi maskeli gösterilir. Onaylanırsa hesap özellikleri açılır; reddedilirse hesap silinir. Onaylanmamış hesapta hesap özellikleri onaylanana kadar kısıtlı kalır; böyle bir hesabın silinmesini support@yulalab.com adresinden isteyebilirsiniz.", "Teens who need approval enter a parent's or guardian's email address. An approval link is sent to it; a new link can be requested after 10 minutes, and at most 5 links are sent per day. The address itself is not stored in our database, only a one-way digest used to limit repeated requests; however, a copy of the sent approval email, including the address and the link, stays in the sent-mail folder of our email account. The link works for 7 days and the approval page shows the teen's email address masked. If approved, account features open; if declined, the account is deleted. While not approved, account features stay limited; you can ask support@yulalab.com to delete such an account."))}
                  {" "}{nextText("motion.approvalCopy", locale, text(locale, "Bu kopya silinene kadar e-posta hesabımızda kalır; silme süresi için taahhüt vermiyoruz, silme talebini support@yulalab.com adresine iletebilirsiniz.", "This copy stays in our email account until it is deleted; we make no commitment on the deletion period, and you can send a deletion request to support@yulalab.com."))}
                  {" "}{nextText("motion.subscriptionStays", locale, text(locale, "Hesabın silinmesi (veli reddi dahil) Apple veya Google'dan alınmış bir aboneliği iptal etmez; yinelenen ödemeyi durdurmak için aboneliği mağaza hesabından iptal edin, iade için Apple veya Google'a başvurun.", "Deleting the account, including after a parent declines, does not cancel a subscription bought from Apple or Google; cancel it in the store account to stop renewal, and contact Apple or Google about refunds."))}
                </p>
              </Section>
            )}

            <Section id="retention" title={text(locale, "Saklama süreleri", "Retention")}>
              <ul className="space-y-2">
                <li>· {text(locale, "Hesap ve ürün verileri: hesap silinene kadar; silmede hemen.", "Account and product data: until the account is deleted; immediately on deletion.")}</li>
                <li>· {nextText("motion.receipt", locale, text(locale, "Silme kaydı (hesap kimliğinin tek yönlü özeti): diğer cihazların silmeyi tanıması için 3 yıl.", "Deletion receipt (one-way digest of the account ID): kept for 3 years so other devices can recognise the deletion."))}</li>
                <li>· {text(locale, "Sağlayıcı günlükleri: ilgili sağlayıcının kendi saklama süresine göre.", "Provider logs: according to each provider's own retention period.")}</li>
                <li>· {nextText("motion.session", locale, text(locale, "Oturum kaydı (IP adresi ve kullanıcı aracısı dahil): oturum açık kaldıkça; çıkışta, oturum sona erdiğinde veya hesap silindiğinde silinir.", "Session record (including IP address and user agent): while the session stays active; deleted on sign-out, when the session ends or when the account is deleted."))}</li>
                <li>· {nextText("motion.backupPeriod", locale, text(locale, "Yedekler: sağlayıcımızın yedekleme düzenine göre kısa süreyle; geri dönüşte silinen hesapları yeniden silmeyi amaçlarız.", "Backups: kept for a short period under our provider's backup schedule; after any restore we aim to delete the deleted accounts again."))}</li>
                {MOTION_PARENTAL_CONSENT_LIVE && (
                  <>
                    <li>· {nextText("motion.unapproved", locale, text(locale, "Onaylanmamış genç hesabı: onaylanana ya da silinene kadar; silme talebi üzerine, en geç 30 gün içinde.", "Unapproved teen account: until approved or deleted; on a deletion request, within 30 days at the latest."))}</li>
                    {added("motion.lastUse")}
                    {added("motion.approvalMailDays")}
                    {added("motion.requestCounter")}
                    <li>· {nextText("motion.approvalCopyPeriod", locale, text(locale, "Gönderilen veli onayı e-postasının kopyası: silinene kadar e-posta hesabımızda kalır; silme süresi için taahhüt vermiyoruz.", "Copy of a sent parental-approval email: stays in our email account until deleted; we make no commitment on the deletion period."))}</li>
                  </>
                )}
                <li>· {nextText("motion.support", locale, text(locale, "Destek yazışmaları: talebinizi yanıtlamak ve sonuçlandırmak için gerektiği sürece saklanır; silinmesini support@yulalab.com adresinden isteyebilirsiniz, talebi en geç 30 gün içinde sonuçlandırırız.", "Support conversations: kept for as long as needed to answer and resolve your request; you can ask for them to be deleted at support@yulalab.com, and we complete the request within 30 days at the latest."))}</li>
                <li>· {text(locale, "Abonelik hakkı kayıtları (uygulama, ürün, mağaza işlem referansı, durum, bitiş): abonelik süresince ve hesap silinene kadar; silmede hemen. Ödeme ve fatura kayıtlarını Apple/Google yasal süre boyunca tutar.", "Subscription entitlement records (app, product, store transaction reference, state, expiry): for the subscription and until the account is deleted; immediately on deletion. Apple/Google keep payment and invoice records for the legally required period.")}</li>
                <li>· {nextText("motion.trialRecord", locale, text(locale, "Motion+ deneme kaydı (mağaza, uygulama, ilk işlem referansı, başlangıç zamanı): ücretsiz denemenin hesap başına bir kez kullanılması için; hesap silinince hemen silinir.", "Motion+ trial record (store, app, original transaction reference, start time): kept so the free trial is used once per account; deleted immediately with the account."))}</li>
              </ul>
            </Section>

            <Section id="your-rights" title={text(locale, "Haklarınız", "Your rights")}>
              <p>{text(locale, "KVKK md. 11 uyarınca şu haklara sahipsiniz:", "Under KVKK article 11 you have the right to:")}</p>
              <ul className="mt-3 space-y-2">
                <li>· {text(locale, "kişisel verilerinizin işlenip işlenmediğini öğrenme ve işlenmişse bilgi isteme;", "learn whether your personal data is processed and, if so, request information about it;")}</li>
                <li>· {text(locale, "işlenme amacını ve verilerin bu amaca uygun kullanılıp kullanılmadığını öğrenme;", "learn the purpose of processing and whether data is used in line with it;")}</li>
                <li>· {text(locale, "verilerin yurt içinde veya yurt dışında aktarıldığı üçüncü kişileri bilme;", "know the third parties in Türkiye or abroad to whom data is transferred;")}</li>
                <li>· {text(locale, "eksik veya yanlış işlenmiş verilerin düzeltilmesini isteme;", "request correction of incomplete or inaccurate data;")}</li>
                <li>· {text(locale, "KVKK md. 7 çerçevesinde silinmesini veya yok edilmesini isteme;", "request erasure or destruction under KVKK article 7;")}</li>
                <li>· {text(locale, "bu işlemlerin, verilerin aktarıldığı üçüncü kişilere bildirilmesini isteme;", "request that these actions be notified to third parties who received the data;")}</li>
                <li>· {text(locale, "yalnız otomatik sistemlerle yapılan analiz sonucunda aleyhinize çıkan bir sonuca itiraz etme;", "object to an adverse outcome arising solely from automated analysis;")}</li>
                <li>· {text(locale, "kanuna aykırı işleme nedeniyle zarara uğrarsanız zararın giderilmesini isteme.", "claim compensation for damage caused by unlawful processing.")}</li>
              </ul>
              <p className="mt-3">
                {text(locale, "AB veya Birleşik Krallık'ta bulunuyorsanız GDPR md. 15–22 kapsamında erişim, düzeltme, silme, işlemeyi kısıtlama, veri taşınabilirliği ve itiraz haklarınız da vardır. İzne dayanan işlemelerde izninizi istediğiniz zaman geri alabilirsiniz.", "If you are in the EU or UK, you also have the rights of access, rectification, erasure, restriction, data portability and objection under GDPR articles 15–22. Where processing is based on your permission, you can withdraw it at any time.")}{" "}
                {text(locale, "Taleplerinizi hesap e-postanızdan (yazılı ya da güvenli elektronik yolla) support@yulalab.com adresine iletebilirsiniz; Türkiye'deki başvurular için en geç 30 gün, AB/UK'deki başvurular için en geç bir ay içinde ücretsiz yanıtlarız. Kişisel Verileri Koruma Kurulu'na veya bulunduğunuz yerdeki veri koruma otoritesine şikâyette bulunma hakkınız saklıdır. Hesap profilinizi uygulamada görebilir, görünen adınızı düzeltebilirsiniz.", "Send requests from your account email (in writing or by secure electronic means) to support@yulalab.com; we answer free of charge within 30 days for requests from Türkiye and within one month for requests from the EU or UK. You have the right to lodge a complaint with the Turkish Personal Data Protection Board or the data protection authority where you live. You can view your account profile and correct your display name in the app.")}{" "}
                {text(locale, "Ebeveyn veya vasiler, gencin hesabıyla ilgili taleplerini aynı adrese iletebilir. Yanlış beyan edilen doğum tarihi destek üzerinden düzeltilir.", "Parents or guardians can send requests about a teen's account to the same address. An incorrectly declared birth date is corrected through support.")}
              </p>
            </Section>

            <Section id="changes" title={text(locale, "Değişiklikler", "Changes")}>
              <p>
                {text(locale, "Bu politikayı güncellersek yukarıdaki tarihi değiştiririz. Veri işleme biçimimizde esaslı bir değişiklik olursa bu sayfada duyururuz ve uygun olduğunda hesap e-postanıza da yazarız.", "If we update this policy we will change the date above. If there is a material change in how we handle data, we will announce it on this page and, where appropriate, also write to your account email.")}
              </p>
            </Section>

            <Section id="processors" title={text(locale, "Veri rolleri ve alt işleyenler", "Data roles and processors")}>
              {processors ? (
                <>
                  <p data-motion-data-roles>
                    {text(locale, "Veri sorumlusu: {controller}.", "The data controller is {controller}.", { controller: providerLine(locale) })}{" "}
                    {processors}
                  </p>
                  <ul className="mt-3 space-y-2">
                    {added("motion.processorDatabase")}
                    {added("motion.processorAccountMail")}
                    {MOTION_PARENTAL_CONSENT_LIVE && added("motion.processorApprovalMail")}
                    {added("motion.processorHost")}
                  </ul>
                  <p className="mt-3">{addedText("motion.stores", locale)}</p>
                  {leadsEnabled() && <p className="mt-3">{addedText("motion.webForm", locale)}</p>}
                </>
              ) : (
                <p data-motion-data-roles>
                  {text(locale, "Veri sorumlusu: {controller}.", "The data controller is {controller}.", { controller: providerLine(locale) })}{" "}
                  {text(locale, "Supabase (Frankfurt, AB) hesap, kimlik doğrulama ve veritabanı hizmetini bizim adımıza sağlar.", "Supabase (Frankfurt, EU) provides the account, authentication and database service on our behalf.")}{" "}
                  {nextText("motion.providers", locale, hostProviders(locale, text(locale, "Resend (Resend, Inc., ABD) hesap e-postalarını (kayıt doğrulama ve parola sıfırlama) gönderir; Netlify (Netlify, Inc., ABD) bu web sitesini ve veli onayı sayfasını barındırır; ikisi de bizim adımıza çalışır.", "Resend (Resend, Inc., USA) sends account emails (sign-up confirmation and password reset), and Netlify (Netlify, Inc., USA) hosts this website and the parental-approval page, both on our behalf.")))}{" "}
                  {MOTION_PARENTAL_CONSENT_LIVE && (
                    <>
                      {text(locale, "Google (Google Workspace) veli onayı e-postalarını bizim adımıza gönderir.", "Google (Google Workspace) sends parental-approval emails on our behalf.")}{" "}
                    </>
                  )}
                  {text(locale, "Verileriniz, yukarıdaki hizmet sağlayıcılarımız aracılığıyla Türkiye dışında işlenir: hesap kayıtları Almanya'da (Frankfurt), hesap e-postaları, web sitesi ve veli onayı e-postaları ise başka ülkelerde işlenen hizmetler üzerinden.", "Your data is processed outside Türkiye by the service providers listed above: account records in Germany (Frankfurt), and account emails, the website and parental-approval emails through services operated in other countries.")}{" "}
                  {text(locale, "Apple ve Google, mağaza satın almaları ve abonelikler için kendi politikalarıyla bağımsız veri sorumlusudur.", "Apple and Google act as independent controllers for store purchases and subscriptions under their own policies.")}
                </p>
              )}
            </Section>

            <Section id="contact" title={text(locale, "İletişim", "Contact")}>
              <p>
                {text(locale, "Veri Sorumlusu", "Data Controller")}: {providerLine(locale)}
                <br />
                {text(locale, "E-posta", "Email")}:{" "}
                <a href="mailto:support@yulalab.com" className="link-wipe text-ink-50">
                  support@yulalab.com
                </a>
                <br />
                {text(locale, "Konum", "Location")}: {company.publisher.country}
              </p>
            </Section>
          </div>
        </div>
      </section>
    </div>
  );
}

function Section({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section>
      <LinkedHeading id={id} className="font-display font-bold text-ink-50 text-[22px] md:text-[24px] mb-3">
        {title}
      </LinkedHeading>
      <div>{children}</div>
    </section>
  );
}
