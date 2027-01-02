import { contentPage } from "@/components/journey/content";
import { LinkedHeading } from "@/components/journey/LinkedHeading";
import { company, providerLine } from "@/data/company";
import { DATA_RIGHTS_COPY, CHILD_DATA_CONTACT } from "@/data/privacy-copy";
import type { Locale } from "@/i18n/locales";
import { localeAlternates, localePath } from "@/i18n/locales";
import type { Metadata } from "next";
import { setRequestLocale } from "next-intl/server";
import { useLocale } from "next-intl";
import { Link } from "@/i18n/navigation";
import { EyebrowChip } from "@/components/common/EyebrowChip";
import { InBrief } from "@/components/legal/InBrief";
import { WhatChanged } from "@/components/legal/WhatChanged";
import { lastUpdated, legalPage } from "@/lib/legal-text";
import { withShareCard } from "@/lib/share-card";

const { text, nextText } = legalPage("privacy-braavolabs");

const LAST_UPDATED = lastUpdated("privacy-braavolabs");

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  return withShareCard(locale, {
    title: text(locale, "Gizlilik · Braavolabs", "Privacy · Braavolabs"),
    description: text(locale, "Braavolabs uygulaması için gizlilik politikası.", "Privacy policy for the Braavolabs application."),
    alternates: {
      canonical: localePath(locale, "/privacy/braavolabs"),
      languages: localeAlternates("/privacy/braavolabs"),
    },
  });
}

export default async function BraavolabsPrivacyPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  return contentPage(<BraavolabsPrivacy />);
}

function BraavolabsPrivacy() {
  const locale = useLocale();

  return (
    <div className="page-enter">
      <section className="relative pt-32 pb-16 lg:pt-40">
        <div className="max-w-3xl mx-auto px-6 lg:px-10">
          <Link
            href="/privacy"
            className="font-mono text-[11px] tracking-widest uppercase text-ink-400 hover:text-ink-200 link-wipe"
          >
            <span aria-hidden className="inline-block rtl:-scale-x-100">←</span> {text(locale, "Gizlilik", "Privacy")}
          </Link>

          <div className="mt-6">
            <EyebrowChip>Braavolabs</EyebrowChip>
          </div>

          <h1 className="mt-6 font-display font-extrabold text-ink-50 leading-[0.96] tracking-tightest text-[40px] sm:text-[52px] md:text-[60px]">
            {text(locale, "Braavolabs gizlilik politikası", "Braavolabs privacy policy")}
          </h1>

          <div className="mt-4 font-mono text-[11px] tracking-widest uppercase text-ink-400">
            {text(locale, "Son güncelleme", "Last updated")}: <time dateTime={LAST_UPDATED}>{LAST_UPDATED}</time>
          </div>

          <InBrief page="privacy-braavolabs" version={LAST_UPDATED} />
          <WhatChanged doc="privacy-braavolabs" />

          <div className="prose-yula mt-10 text-[15.5px] leading-[1.75] text-ink-200 space-y-8">
            <Section id="summary" title={text(locale, "Özet", "Summary")}>
              <p>
                {text(locale, "Braavolabs (com.braavolabs.mobile), otonom AI iş akışlarınızı izlemenize ve insan-onay-döngüsünde tutmanıza yardım eden mobil bir uygulamadır. Uygulamayı kullanırken yalnızca işlevsellik için gereken minimum veriyi topluyoruz; verinizi reklam veya model eğitimi için kullanmıyoruz.", "Braavolabs (com.braavolabs.mobile) is a mobile app that helps you monitor your autonomous AI workflows with a human-in-the-loop. We collect only the minimum data needed for the app to function; we never use your data for advertising or model training.")}
              </p>
            </Section>

            <Section id="data-we-collect" title={text(locale, "Topladığımız veriler", "Data we collect")}>
              <ul className="list-disc ps-5 space-y-2">
                <li>
                  <strong className="text-ink-100">{text(locale, "Hesap bilgileri", "Account information")}</strong>:
                  {" "}{text(locale, "E-posta, ad, hashlanmış parola (bcrypt). Üçüncü taraf sağlayıcılarla SSO seçtiğinizde sağlayıcının kimlik tokenı alınır.", "Email, name, hashed password (bcrypt). If you sign in via a third-party SSO provider, we receive that provider's identity token.")}
                </li>
                <li>
                  <strong className="text-ink-100">{text(locale, "Uygulama kullanım verileri", "Application usage data")}</strong>:
                  {" "}{text(locale, "Oluşturduğunuz workflow'lar, run sonuçları, onay kararları ve entegrasyon yapılandırmaları çalışma alanınıza aittir. Ortak bir çalışma alanında başka üyeler de bulunabilir; bu içerikler yalnızca size ait kişisel kayıtlar olarak değerlendirilmemelidir.", "Workflows you create, run results, approval decisions and integration configurations belong to your workspace. A shared workspace may have other members; this content should not be treated as personal records belonging only to you.")}
                </li>
                <li>
                  <strong className="text-ink-100">{text(locale, "Cihaz tanımlayıcıları", "Device identifiers")}</strong>:
                  {" "}{text(locale, "Push bildirimi göndermek için Expo Push tokenı. Reklam ID'si toplanmaz.", "Expo Push token for sending notifications. We do not collect advertising IDs.")}
                </li>
                <li>
                  <strong className="text-ink-100">{text(locale, "Çökme raporları", "Crash reports")}</strong>:
                  {" "}{text(locale, "Çökme ve performans tanılama verileri (Sentry): hata yığın izleri, cihaz ve işletim sistemi bilgisi, oturum verileri. Gizli değerler ve kişisel alanlar gönderilmeden önce temizlenir; Sentry gönderim sırasında IP adresinizi alabilir.", "Crash and performance diagnostics via Sentry: error stack traces, device and operating-system details and session data. Secrets and personal fields are scrubbed before sending; Sentry may receive your IP address when the data is sent.")}
                </li>
                <li>
                  <strong className="text-ink-100">{text(locale, "Satın alma bilgileri", "Purchase information")}</strong>:
                  {" "}{text(locale, "Apple App Store ve Google Play, ödemeyi sizden alır; biz yalnızca abonelik durumunu (aktif/pasif/seviye) ve makbuzun doğrulama bilgisini görüyoruz.", "Apple App Store and Google Play receive your payment; we only see the subscription status (active/inactive/tier) and the receipt verification data.")}
                </li>
              </ul>
            </Section>

            <Section id="third-parties" title={text(locale, "Üçüncü taraflar", "Third parties")}>
              <ul className="list-disc ps-5 space-y-2">
                <li>
                  <strong className="text-ink-100">Apple App Store / Google Play</strong>:
                  {" "}{text(locale, "Yalnızca abonelik ödemelerini işler. Makbuzu doğrulamak için Apple App Store Server API ve Google Play Developer API kullanılır.", "Processes subscription payments. We use Apple's App Store Server API and Google Play Developer API to validate receipts.")}
                </li>
                <li>
                  <strong className="text-ink-100">Sentry</strong>:
                  {" "}{text(locale, "Çökme ve performans raporlaması; gizli değerler ve kişisel alanlar gönderilmeden önce temizlenir.", "Crash and performance reporting; secrets and personal fields are scrubbed before sending.")}
                </li>
                <li>
                  <strong className="text-ink-100">Anthropic / Groq</strong>:
                  {" "}{text(locale, "Kendi sağlayıcı anahtarınızı eklemediyseniz AI özelliklerindeki istem ve içerik bizim adımıza Anthropic'e, sınırlı sayıda başlangıç çalıştırmasında Groq'a gönderilir. Kendi anahtarınızı eklerseniz içerik, seçtiğiniz sağlayıcıya onun koşullarıyla gider.", "Without a provider key of your own, prompts and content in AI features are sent on our behalf to Anthropic, and to Groq for a limited number of starter runs. With your own key, content goes to the provider you selected under its terms.")}
                </li>
                <li>
                  <strong className="text-ink-100">Expo / EAS Push</strong>:
                  {" "}{text(locale, "Bildirim teslimatı için push tokenı saklanır.", "Stores push tokens for notification delivery.")}
                </li>
                <li>
                  <strong className="text-ink-100">{text(locale, "Sizin yapılandırdığınız entegrasyonlar", "Integrations you configure")}</strong>:
                  {" "}{text(locale, "Slack, GitHub, vs. — bu entegrasyonların gizlilik politikaları bağımsızdır. Token'larınız şifrelenmiş olarak hesabınızda saklanır.", "Slack, GitHub, etc. — their privacy policies are independent. Your tokens are stored encrypted in your account.")}
                </li>
              </ul>
            </Section>

            <Section id="data-retention" title={text(locale, "Veri saklama", "Data retention")}>
              <p>
                {text(locale, "Hesap silme, kullanıcı kaydınızı kaldırır. Çalışma alanının son üyesiyseniz çalışma alanı kayıtları da silinir; başka üyeler varsa çalışma alanı içeriği, etkinlik ve mağaza abonelik kayıtları o çalışma alanında kalır. Silme kapsamı ve geçerli saklama yükümlülükleri doğrulanmış talebiniz için açıklanır. Aboneliği iptal etmek ayrı bir işlemdir.", "Account deletion removes your user record. If you are the workspace's last member, workspace records are also deleted; if other members remain, workspace content, activity and store subscription records remain with that workspace. The deletion scope and applicable retention obligations are explained for your verified request. Subscription cancellation is a separate action.")}
              </p>
              <p className="mt-4">
                {text(locale, "Hata kayıtları (Sentry) en fazla 90 gün saklanır.", "Error logs (Sentry) are kept for at most 90 days.")}
              </p>
              <p className="mt-4">
                {text(locale, "Hesap silme adımları ve uygulama dışından talep yolu: ", "Account deletion steps and the request path outside the app: ")}
                <a href="https://www.braavolabs.com/legal/account-deletion" rel="noopener" className="link-wipe text-ink-50">
                  {text(locale, "Braavolabs hesabını silme", "Delete your Braavolabs account")}
                </a>.
              </p>
            </Section>

            <Section id="children" title={nextText("braavolabs.ageTitle", locale, text(locale, "Çocuklar", "Children"))}>
              <p>
                {nextText("braavolabs.age", locale, CHILD_DATA_CONTACT[locale as Locale])}
              </p>
            </Section>

            <Section id="your-rights" title={text(locale, "Haklarınız", "Your rights")}>
              <p>
                {DATA_RIGHTS_COPY[locale as Locale]}
              </p>
              <p className="mt-4">
                {text(locale, "Bu haklar erişim, düzeltme, silme, işlemeyi kısıtlama, taşınabilirlik, itiraz ve rızayı geri almayı kapsar. Yanıtımızı yeterli bulmazsanız Kişisel Verileri Koruma Kurulu'na veya AB'de yaşadığınız ya da çalıştığınız yerdeki denetim makamına şikâyette bulunabilirsiniz. Hakkınızda hukuki sonuç doğuran otomatik karar vermeyiz. Hesap verilerini vermek hizmet için zorunludur; vermezseniz hesap açılamaz.", "These rights cover access, rectification, erasure, restriction, portability, objection and withdrawal of consent. If you are not satisfied with our answer, you can complain to the Turkish Personal Data Protection Board or to the supervisory authority where you live or work in the EU. We do not make automated decisions that produce legal effects about you. Account data is required for the service; without it we cannot open an account.")}
              </p>
            </Section>

            <Section id="data-security" title={text(locale, "Veri güvenliği", "Data security")}>
              <p>
                {text(locale, "İletişim TLS 1.2+ ile şifrelenir. Parolalar bcrypt ile hashlenir. Veritabanı yedekleri gzip ile sıkıştırılarak saklanır. Üçüncü taraf entegrasyon token'ları kullanıcı başına özel anahtar ile şifrelenir.", "Communication is encrypted with TLS 1.2+. Passwords are hashed with bcrypt. Database backups are stored gzip-compressed. Third-party integration tokens are encrypted per-user.")}
              </p>
            </Section>

            <Section id="changes" title={text(locale, "Değişiklikler", "Changes")}>
              <p>
                {text(locale, "Bu politikayı zaman zaman güncelleyebiliriz. Önemli değişiklikleri uygulama içi bildirimle ve bu sayfada belirtilen 'Son güncelleme' tarihiyle duyururuz.", "We may update this policy from time to time. Significant changes will be announced via in-app notice and reflected in the 'Last updated' date on this page.")}
              </p>
            </Section>

            <Section id="contact" title={text(locale, "İletişim", "Contact")}>
              <p>
                {text(locale, "Veri Sorumlusu", "Data Controller")}: {providerLine(locale)}<br />
                {text(locale, "E-posta", "Email")}: <a href="mailto:support@yulalab.com" className="link-wipe text-ink-50">support@yulalab.com</a><br />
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
