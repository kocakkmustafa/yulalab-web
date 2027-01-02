import { contentPage } from "@/components/journey/content";
import { LinkedHeading } from "@/components/journey/LinkedHeading";
import { company, providerLine } from "@/data/company";
import { LANGUAGE_STORAGE_COPY } from "@/data/privacy-copy";
import type { Locale } from "@/i18n/locales";
import { localeAlternates, localePath } from "@/i18n/locales";
import type { Metadata } from "next";
import { setRequestLocale } from "next-intl/server";
import { useLocale } from "next-intl";
import { Link } from "@/i18n/navigation";
import { ArrowUpRight } from "@/components/common/icons";
import { EyebrowChip } from "@/components/common/EyebrowChip";
import { projects } from "@/data/projects";
import { GlassSheen } from "@/components/common/GlassSheen";
import { checkSwitch } from "@/server/intake-switches";
import { leadsEnabled } from "@/server/lead-surface";
import { CURRENT_NOTICE_VERSION } from "@/lib/consent";
import { InBrief } from "@/components/legal/InBrief";
import { PrivacyNoticeSections } from "@/components/legal/PrivacyNoticeSections";
import { attributionEnabled } from "@/lib/analytics/client";
import { fieldSpeedEnabled } from "@/lib/field-speed";
import { hostSentence } from "@/lib/host-text";
import { legalPage } from "@/lib/legal-text";
import { livePrivacyNotice, openingEnabled } from "@/lib/privacy-notice";
import { withShareCard } from "@/lib/share-card";

const { text } = legalPage("privacy");

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  return withShareCard(locale, {
    title: text(locale, "Gizlilik", "Privacy"),
    description: text(locale, "Braavolabs, Burun Farkı ve LifeOS için gizlilik politikalarımız.", "Privacy policies for Braavolabs, Burun Farkı and LifeOS."),
    alternates: {
      canonical: localePath(locale, "/privacy"),
      languages: localeAlternates("/privacy"),
    },
  });
}

export default async function PrivacyIndexPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  // The form's own switch, not a sentence written once. See below.
  return contentPage(<PrivacyIndex formOpen={leadsEnabled()} />);
}

// Only products with a dedicated /privacy/<slug> route belong here — a
// "coming-soon" product is covered separately by development scope, so
// linking to a policy page that doesn't exist would be a dead link. Filter
// stays semantic (not a slug allow-list) so a future product automatically
// joins this index the moment it ships its own policy page and status.
// Motion apps are covered by the one /privacy/motion card below, even once an
// app is live (Ostinato): they have no /privacy/<slug> route of their own.
const MOTION_FAMILY_SLUGS: ReadonlySet<string> = new Set(["choreia", "lissom", "gravita", "jablab", "ostinato"]);
const projectsWithPrivacyPolicy = projects.filter((p) => p.status !== "coming-soon" && !MOTION_FAMILY_SLUGS.has(p.slug));

function PrivacyIndex({ formOpen }: { formOpen: boolean }) {
  const locale = useLocale();
  // YL-073: null while the switch is off; then the published text below is shown, word for word.
  const notice = livePrivacyNotice();
  // YL-MOVE1: null until the site has moved; the next notice names the host itself.
  const host = hostSentence(locale);

  return (
    <div className="page-enter relative">
      <GlassSheen />
      <div className="ambient" aria-hidden />
      <section className="relative pt-32 pb-16 lg:pt-40">
        <div className="max-w-4xl mx-auto px-6 lg:px-10">
          <EyebrowChip>{text(locale, "Gizlilik", "Privacy")}</EyebrowChip>

          <h1 className="mt-7 font-display font-extrabold text-ink-50 leading-[0.96] tracking-tightest text-[44px] sm:text-[56px] md:text-[64px]">
            {text(locale, "Verinize saygı duyuyoruz.", "We respect your data.")}
          </h1>

          <p className="mt-4 font-mono text-[11px] tracking-widest uppercase text-ink-400">
            {text(locale, "Bildirim sürümü", "Notice version")}: <time dateTime={CURRENT_NOTICE_VERSION} dir="ltr">{CURRENT_NOTICE_VERSION}</time>
          </p>

          <InBrief page="privacy" version={CURRENT_NOTICE_VERSION} />

          <p className="mt-7 max-w-[52ch] text-[16.5px] md:text-[17.5px] leading-[1.6] text-ink-300">
            {text(locale, "Verilerin işlenme biçimi ürüne ve sürüme göre değişir. İlgili ürünün gizlilik bilgilerini aşağıdan açabilir; erişim, düzeltme veya silme sorularınız için bizimle iletişime geçebilirsiniz.", "Data handling varies by product and version. Open the relevant privacy information below, or contact us with questions about access, correction or deletion.")}
          </p>

          <div className="mt-12 grid grid-cols-1 md:grid-cols-3 gap-4">
            {projectsWithPrivacyPolicy.map((p) => (
              <Link
                key={p.slug}
                href={`/privacy/${p.slug}`}
                className="group block rounded-[3px] border border-[color:var(--yula-hairline)] bg-[color:var(--yula-surface-raised)] p-6 transition-colors focusable"
              >
                <div className="flex items-center justify-between">
                  <span lang="en" className="font-mono text-[11px] tracking-widest uppercase text-ink-300">
                    {p.slug}
                  </span>
                  <ArrowUpRight
                    size={14}
                    strokeWidth={2}
                    className="arrow-nudge text-ink-400 group-hover:text-ink-100"
                  />
                </div>
                <div className="mt-6 font-display font-bold text-[22px] text-ink-50">
                  {p.name}
                </div>
                <div className="mt-2 text-sm text-ink-300 leading-relaxed">
                  {text(locale, "Politikayı oku →", "Read the policy →")}
                </div>
              </Link>
            ))}

            {/* Motion family scope; app-specific data flows require their own policy details. */}
            <Link
              href="/privacy/motion"
              className="group block rounded-[3px] border border-[color:var(--yula-hairline)] bg-[color:var(--yula-surface-raised)] p-6 transition-colors focusable"
            >
              <div className="flex items-center justify-between">
                <span lang="en" className="font-mono text-[11px] tracking-widest uppercase text-ink-400">
                  motion
                </span>
                <ArrowUpRight
                  size={14}
                  strokeWidth={2}
                  className="arrow-nudge text-ink-400 group-hover:text-ink-100"
                />
              </div>
              <div className="mt-6 font-display font-bold text-[22px] text-ink-50">
                {text(locale, "Motion uygulamaları", "Motion apps")}
              </div>
              <div className="mt-2 text-sm text-ink-300 leading-relaxed">
                {text(locale, "Choreia · Lissom · Gravita · JabLab · Ostinato — gizlilik kapsamı →", "Choreia · Lissom · Gravita · JabLab · Ostinato — privacy scope →")}
              </div>
            </Link>
          </div>

          {notice ? (
            <PrivacyNoticeSections
              notice={notice}
              locale={locale as Locale}
              state={{
                formOpen,
                formClosed: !formOpen,
                gateOn: formOpen && checkSwitch("REQUEST_GATE_ENABLED") === "on",
                altchaOn: formOpen && checkSwitch("ALTCHA_ENABLED") === "on",
                eventsOn: attributionEnabled(),
                speedOn: fieldSpeedEnabled(),
                openingOn: openingEnabled(),
              }}
            />
          ) : (
          <>
          {/* This site's OWN measurement, as distinct from the products'.
              Written from the code rather than from a template: every field
              named below is a field that actually exists in
              src/lib/analytics/events.ts, and every field absent from that
              contract is named here as absent. The site loads no
              third-party analytics script (no such package or <Script> exists
              in the repo); the first-party funnel below is the only
              measurement. */}
          <div className="mt-16 pt-10 border-t border-white/10">
            <LinkedHeading as="div" id="measurement" className="font-mono text-[11px] tracking-widest uppercase text-ink-400 mb-3">
              {text(locale, "Bu sitenin kendi ölçümü", "This site's own measurement")}
            </LinkedHeading>
            <p className="text-[15px] leading-[1.65] text-ink-200 max-w-[60ch]">
              {text(locale, "Bu bölüm hem yulalab.com'u hem links.yulalab.com'u kapsar. İki site de üçüncü taraf bir analitik ya da sayfa görüntüleme betiği yüklemez.", "This section covers both yulalab.com and links.yulalab.com. Neither site loads a third-party analytics or page-view script.")}
            </p>
            <p className="mt-4 text-[15px] leading-[1.65] text-ink-200 max-w-[60ch]">
              {text(locale, "Buna ek olarak, hangi ürün sayfasının kaç kişiyi ürünün kendi mağazasına ya da sitesine gönderdiğini ölçen kendi huni kaydımızı yazdık — her iki site de aynı kaydı kullanır. Huni kaydı yapılandırmaya bağlıdır. Etkin olduğu akışta saklanan alanlar şunlardır: olay adı (sabit bir listeden), olay sürüm numarası, ürün kısa adı, dil, sorgu dizesi olmadan sayfa yolu, varsa kampanya etiketleri (utm_source/medium/campaign/content), tıklanan dış bağlantının adresi (sorgu dizesi ve çapa kaldırılmış hâliyle), o bağlantının sınıfı (mağaza / web / site-içi) ve zaman damgası. Her kaydın ayrıca oturum takma adı, rastgele bir kayıt numarası ve saklama süresinin sona erdiği tarih bulunur. Bu listenin dışında hiçbir şey saklanmaz.", "On top of that we have written our own funnel record, measuring how many people a product page sends on to that product's own store or site; both sites use the same record. Funnel recording depends on configuration. In the enabled flow, the recorded fields are: event name (from a fixed list), event version number, product short name, language, page path without any query string, campaign tags if present (utm_source/medium/campaign/content), the address of the outbound link clicked (with its query string and fragment removed), that link's class (store / web / internal), and a timestamp. Each record also carries a session pseudonym, a random record identifier and the retention expiry date. Nothing outside that list is stored.")}
            </p>
            <p className="mt-4 text-[15px] leading-[1.65] text-ink-200 max-w-[60ch]">
              {text(locale, "Bu kayıt IP adresi veya tarayıcı kimliğini saklamaz; ad, e-posta, mesaj ya da ürün içi veri alanı istemez. Alan listesi ve kabul edilen biçimler uygulamada ve veritabanında sınırlandırılır. Kampanya etiketlerine veya sayfa yollarına kişisel bilgi eklenmemelidir. Ziyaretçiyi tanımlayan tek değer, sekmeniz kapanınca silinen rastgele bir jetondan türetilen ve her gün yenilenen takma addır; geriye çevrilemez ve iki farklı günü birbirine bağlamaz. Ham kayıtlar için 30 günlük saklama süresi tanımlıdır; süresi dolan kayıtlar yetkili temizlik işi çalıştığında silinir.", "This record does not store IP addresses or browser fingerprints and does not request fields for names, email addresses, messages or in-product data. Field names and accepted formats are constrained in the application and database. Campaign tags and page paths must not contain personal information. The only value identifying a visitor is a pseudonym derived from a random token that is erased when your tab closes, re-derived daily; it is not reversible and does not link two different days together. Raw records have a 30-day retention period; expired records are removed when the authorized cleanup job runs.")}
            </p>
            <p className="mt-4 text-[15px] leading-[1.65] text-ink-200 max-w-[60ch]">
              {text(locale, "Ölçüm etkinleştirildiğinde huni kaydı ayrıca şu olayları içerir: ana sayfa görüntüleme, iletişim formunun başlangıcı (forma ilk odaklanma) ve gönderimi. Bu olaylar yalnızca eylemin gerçekleştiğini bildirir; forma yazdığınız hiçbir şey olaya girmez. Ölçüm sitenin 14 dil sürümünün tümünde yapılır; kaydedilen dil bu 14 dilden biridir. Bu huni kaydı yukarıda anılan sayfa-görüntüleme ölçümünden ayrıdır; çerez kullanmaz, dış servis çağırmaz, kayıtlar kendi veritabanımıza yazılır.", "When measurement is enabled, the funnel record also includes these events: home page view, and contact form start (first focus on the form) and submission. These events only report that the action happened; nothing you type into a form enters an event. Measurement runs on all 14 language versions of the site, and the recorded language is one of those 14. This funnel record is separate from the page-view measurement mentioned above; it sets no cookies, calls no external service, and records are written to our own database.")}
            </p>
          </div>

          <p className="mt-5 text-sm leading-relaxed text-ink-200" data-language-storage-notice>{LANGUAGE_STORAGE_COPY[locale as Locale]}</p>
          {host && <p className="mt-5 text-sm leading-relaxed text-ink-200" data-site-host>{host}</p>}

          {/* Contact data. Written from the schema, column by column — every
              field named here exists in db/migrations/0002, and every column
              that migration creates is named here. tests/privacy-lead-anchor
              fails if the two drift. This section had to exist BEFORE
              LEADS_ENABLED could ever be set: the page described the funnel
              record in detail and said nothing at all about contact data. */}
          <div className="mt-16 pt-10 border-t border-white/10">
            <LinkedHeading as="div" id="when-you-write" className="font-mono text-[11px] tracking-widest uppercase text-ink-300 mb-3">
              {text(locale, "Bize yazdığınızda", "When you write to us")}
            </LinkedHeading>
            {/* Which of these two sentences is true is decided by the SAME
                switch that renders the form, not by remembering to edit a
                paragraph. "There is no contact form" is a statement in a
                privacy notice; leaving it written down means it survives the
                day a form appears, and a notice that describes a site other
                than the one in front of you is worse than no notice. */}
            <p className="text-[15px] leading-[1.65] text-ink-200 max-w-[60ch]">
              {formOpen
                ? text(locale, "Sitede bir iletişim formu var ve gönderdiğiniz bilgiler aşağıda anlatılan kayda girer. İletişim sayfasındaki e-posta adresi de çalışmaya devam eder; o adrese yazdığınızda mesajınız sıradan bir e-posta olarak gelir ve bu veritabanına girmez.", "There is a contact form on the site, and what you send through it enters the record described below. The email address on the contact page keeps working too; writing to it means an ordinary email that never enters this database.")
                : text(locale, "Şu an sitede bir iletişim formu YOK: iletişim sayfası doğrudan e-posta adresimizi gösterir, yani bize yazdığınızda mesajınız sıradan bir e-posta olarak gelir ve bu sitenin bir veritabanına girmez. Aşağıdaki bölüm, form açıldığında ne olacağını önceden anlatır — açılmadan yazılmıştır, çünkü toplamaya başladıktan sonra anlatmak geç olurdu.", "There is no contact form on the site today: the contact page shows our email address directly, so writing to us means an ordinary email that never enters a database here. The section below describes what will happen when a form does open — written before it opens, because describing it afterwards would be too late.")}
              {" "}
              <Link href="/contact" className="underline underline-offset-4 focusable">
                {text(locale, "İletişim sayfasına git.", "Go to the contact page.")}
              </Link>
            </p>
            <p className="mt-4 text-[15px] leading-[1.65] text-ink-200 max-w-[60ch]">
              {(formOpen ? text(locale, "Saklanan alanların tam listesi şudur: adınız, e-posta adresiniz, isterseniz şirket adınız, hangi konuda yazdığınız (ürün, birlikte çalışma, ortaklık, basın, veri talebi), ürün konusuysa hangi ürün, mesajınızın kendisi, sayfanın dili, talebin bizdeki durumu, kaydın oluşturulma tarihi, saklama süresinin sona erdiği tarih, rastgele bir kayıt numarası ve 24 saat içinde aynı e-posta adresi, konu, ürün ve mesajla yapılan tekrar gönderimleri tanımak için kullanılan bir eşleştirme değeri. Studio başvurularında bütçe aralığı, zamanlama ve kararı veren rol yanıtları mesajınıza eklenir.", "The complete list of what is stored is: your name, your email address, your company if you choose to give one, what you are writing about (product, working together, partnership, press, or a data request), which product if it is about one, your message itself, the page language, the status of the request on our side, the date the record was created, the retention expiry date, a random record identifier, and a matching value used to recognize repeated submissions with the same email address, subject, product and message within 24 hours. For Studio applications, your budget band, timing and decision-making role are appended to the message.") : text(locale, "Form açıldığında saklanacak alanların tam listesi şudur: adınız, e-posta adresiniz, isterseniz şirket adınız, hangi konuda yazdığınız (ürün, birlikte çalışma, ortaklık, basın, veri talebi), ürün konusuysa hangi ürün, mesajınızın kendisi, sayfanın dili, talebin bizdeki durumu, kaydın oluşturulma tarihi, saklama süresinin sona erdiği tarih, rastgele bir kayıt numarası ve 24 saat içinde aynı e-posta adresi, konu, ürün ve mesajla yapılan tekrar gönderimleri tanımak için kullanılan bir eşleştirme değeri. Studio başvurularında bütçe aralığı, zamanlama ve kararı veren rol yanıtları mesajınıza eklenir.", "When a form does open, the complete list of what is stored is: your name, your email address, your company if you choose to give one, what you are writing about (product, working together, partnership, press, or a data request), which product if it is about one, your message itself, the page language, the status of the request on our side, the date the record was created, the retention expiry date, a random record identifier, and a matching value used to recognize repeated submissions with the same email address, subject, product and message within 24 hours. For Studio applications, your budget band, timing and decision-making role are appended to the message."))}
            </p>
            <p className="mt-4 text-[15px] leading-[1.65] text-ink-200 max-w-[60ch]">
              {text(locale, "Rızanız ayrı bir kayıt olarak tutulur: hangi tarihli bildirim metnini kabul ettiğiniz, ne zaman kabul ettiğiniz ve hukuki dayanağı. Bunu bir 'onayladı' kutucuğu yerine böyle saklıyoruz çünkü kutucuk 'neye onay verdiniz' sorusunu yanıtlayamaz — sonradan bu sayfayı düzenlemek, gerçekte kabul ettiğiniz şeyi geriye dönük yeniden tarif ederdi.", "Your consent is kept as its own record: which dated version of the notice you accepted, when you accepted it, and the lawful basis. We store it this way rather than as a 'consented' checkbox because a checkbox cannot answer what you consented TO — editing this page later would retroactively re-describe what you actually agreed to.")}
            </p>
            <p className="mt-4 text-[15px] leading-[1.65] text-ink-200 max-w-[60ch]">
              {text(locale, "Size makbuz göndermek ve mesajınızı doğru kişiye yönlendirmek için ayrı bir gönderim kuyruğu kullanılır. O kuyruk mesajınızın metnini TAŞIMAZ — kayıt numarası, dil, hangi konu olduğu ve nereye yönlendirileceği bulunur. Kuyruk kayıtları için 30, iletişim kayıtları için 180 günlük saklama süresi tanımlıdır; ilgili tarih her kayıtta tutulur. Teslim edilen bildirimlerin saklama tarihi, teslimatın ardından en az 24 saat kalacak şekilde uzatılabilir. Süresi dolan kayıtlar yetkili temizlik işi çalıştığında silinir.", "A separate delivery queue is used to send you a receipt and route your message to the right person. That queue does NOT carry the text of your message — it carries the record number, language, what the enquiry is about, and where it should go. The retention period is 30 days for queue records and 180 days for contact records; the relevant date is stored on each record. Delivered notifications may have their retention date extended to allow at least 24 hours after delivery. Expired records are removed when the authorized cleanup job runs.")}
            </p>
          </div>
          </>
          )}

          <div className="mt-16 pt-10 border-t border-white/10" data-publisher-identity>
            <LinkedHeading as="div" id="controller" className="font-mono text-[11px] tracking-widest uppercase text-ink-300 mb-3">
              {text(locale, "Veri Sorumlusu", "Data Controller")}
            </LinkedHeading>
            <p className="text-[15px] leading-[1.65] text-ink-200 max-w-[60ch]">
              {providerLine(locale)}
              <br />
              {text(locale, "Konum", "Location")}: {company.publisher.country}
              <br />
              {text(locale, "E-posta", "Email")}:{" "}
              <a href={`mailto:${company.contact.email}`} className="link-wipe text-ink-50">
                {company.contact.email}
              </a>
            </p>
          </div>

          <div className="mt-16 pt-10 border-t border-white/10">
            <LinkedHeading as="div" id="framework" className="font-mono text-[11px] tracking-widest uppercase text-ink-300 mb-3">
              {text(locale, "Ortak Çerçeve", "Shared Framework")}
            </LinkedHeading>
            {notice ? null : (
            <p className="text-[15px] leading-[1.65] text-ink-200 max-w-[60ch]">
              {text(locale, "Veri kategorileri, üçüncü taraflar, saklama süreleri ve hak taleplerinin kapsamı ilgili ürünün gizlilik bilgilerinde ele alınır. Motion sayfası, Motion uygulamalarının (Choreia, Lissom, Gravita, JabLab ve Ostinato) ortak hesap ve veri kapsamını anlatır; uygulama ve sürüme özgü ayrıntılar için bizimle iletişime geçebilirsiniz.", "Data categories, third parties, retention periods and the scope of rights requests are addressed in the relevant product privacy information. The Motion page describes the shared account and data scope of the Motion apps (Choreia, Lissom, Gravita, JabLab and Ostinato); contact us for app- and version-specific details.")}
            </p>
            )}
            <p className="mt-4 text-[15px] leading-[1.65] text-ink-200 max-w-[60ch]">
              {text(locale, "Bu metin birden çok dilde sunulur. Çeviriler arasında fark olması hâlinde Türkçe metin esas alınır; bu, bulunduğunuz ülkenin tüketicilere tanıdığı emredici hakları sınırlamaz.", "This text is provided in several languages. If translations differ, the Turkish version prevails; this does not limit mandatory consumer rights in your country.")}
            </p>
            <div className="mt-6">
              <Link
                href="/contact"
                className="inline-flex items-center gap-2 text-sm text-ink-200 hover:text-ink-50 link-wipe"
              >
                {text(locale, "Veri talebi veya soru için iletişim", "Contact us for data requests or questions")}
                <ArrowUpRight size={14} strokeWidth={2} className="arrow-nudge" />
              </Link>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
