import { localeAlternates, localePath } from "@/i18n/locales";
import { motionPublishedSentence } from "@/data/motion-store-names";
import { accountName } from "@/lib/legal-text";
import { localized, text } from "@/lib/localized";
import { helpAnchor, supportProductFaq } from "@/data/support-faq";
import { REPLY_TIME_LIVE } from "@/data/reply-time-switch";
import { CopyAddress } from "@/components/support/CopyAddress";
import { OpenLinkedQuestion } from "@/components/support/OpenLinkedQuestion";
import { ProductSectionLink } from "@/components/support/ProductSectionLink";
import type { Metadata } from "next";
import { SectionLink } from "@/components/common/SectionLink";
import { setRequestLocale } from "next-intl/server";
import { useLocale } from "next-intl";
import { Link } from "@/i18n/navigation";
import { ArrowUpRight } from "@/components/common/icons";
import { EyebrowChip } from "@/components/common/EyebrowChip";
import { GlassSheen } from "@/components/common/GlassSheen";
import { withShareCard } from "@/lib/share-card";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  return withShareCard(locale, {
    title: text(locale, "Destek", "Support"),
    description: text(locale, "Braavolabs, Burun Farkı, LifeOS ve Motion uygulamaları için destek ve sıkça sorulan sorular.", "Support and FAQ for Braavolabs, Burun Farkı, LifeOS, and the Motion apps."),
    alternates: {
      canonical: localePath(locale, "/support"),
      languages: localeAlternates("/support"),
    },
  });
}

export default async function SupportPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <Support />;
}

function Support() {
  const locale = useLocale();
  // WEB-237: the same sentence and app-name source as privacy/motion and delete-account/motion; it opens the answer of the
  // question that lists the five Motion apps, so "of these" can only mean those five.
  const motionPublished = motionPublishedSentence(locale);
  const supportSubject = text(locale, "Ürün desteği / geri bildirim", "Product support / feedback");
  const supportBody = text(locale, "Ürün:\nSürüm / build:\nCihaz ve işletim sistemi:\nYapmak istediğim görev:\nBeklenen sonuç:\nGerçek sonuç / takıldığım adım:\nTekrar oluşturma adımları:\n\nŞifre, doğrulama kodu, API anahtarı veya özel kayıt ekleme. Ekran görüntüsündeki kişisel bilgileri kapat.", "Product:\nVersion / build:\nDevice and operating system:\nTask I wanted to complete:\nExpected result:\nActual result / step where I got stuck:\nSteps to reproduce:\n\nDo not include passwords, verification codes, API keys or private records. Redact personal information in screenshots.");
  const supportHref = `mailto:support@yulalab.com?subject=${encodeURIComponent(supportSubject)}&body=${encodeURIComponent(supportBody)}`;

  const products = supportProductFaq();
  const linkLabel = text(locale, "Bu sorunun bağlantısı", "Link to this question");

  return (
    <div className="page-enter relative">
      <OpenLinkedQuestion />
      <GlassSheen />
      <div className="ambient" aria-hidden />
      <section className="relative pt-32 pb-16 lg:pt-40">
        <div className="max-w-3xl mx-auto px-6 lg:px-10">
          <EyebrowChip>{text(locale, "Destek", "Support")}</EyebrowChip>

          <h1 className="mt-7 font-display font-extrabold text-ink-50 leading-[0.96] tracking-tightest text-[40px] sm:text-[52px] md:text-[60px]">
            {text(locale, "Yardımcı olalım.", "We're here to help.")}
          </h1>

          <p className="mt-7 max-w-[52ch] text-[16.5px] md:text-[17.5px] leading-[1.6] text-ink-300">
            {text(locale, "Destek ve geri bildirim için support@yulalab.com adresine yazabilirsin. Ürün adı, sürüm ve takıldığın adım çözümü incelememize yardımcı olur. Şifre, doğrulama kodu, API anahtarı veya özel kayıt gönderme.", "Email support@yulalab.com for support or feedback. Include the product, version and step where you got stuck so we can investigate. Do not send passwords, verification codes, API keys or private records.")}
          </p>

          {/* WEB-038: a target, not a promise, until REPLY_TIME_LIVE; personal data requests keep the periods the privacy policy sets. */}
          <p className="mt-4 max-w-[52ch] text-[14.5px] leading-[1.6] text-ink-400" data-testid="support-response-target">
            {REPLY_TIME_LIVE
              ? text(locale, "3 iş günü içinde cevap veririz.", "We reply within 3 business days.")
              : text(locale, "İlk yanıt için hedefimiz 3 iş günüdür. Bu bir hedeftir; taahhüt ya da hizmet seviyesi sözü değildir ve yoğunluğa göre değişebilir.", "Our target for a first reply is 3 business days. This is a target, not a commitment or a service level agreement, and it can vary with volume.")}{" "}
            {text(locale, "Kişisel veri talepleri için geçerli süreler gizlilik politikasında yazar.", "For personal data requests, the applicable time limits are set out in the privacy policy.")}{" "}
            <Link href="/privacy" className="inline-flex min-h-11 items-center underline underline-offset-4 text-ink-100 focusable" data-testid="support-response-privacy">
              {text(locale, "Gizlilik politikaları", "Privacy policies")}
            </Link>
          </p>

          <div className="mt-12 grid grid-cols-1 md:grid-cols-2 gap-5">
            <a
              href={supportHref}
              className="group block rounded-2xl border border-white/15 hover:border-white/30 hover:bg-white/[0.04] p-6 transition-colors focusable"
            >
              <div className="font-mono text-[11px] tracking-widest uppercase text-ink-400">
                {text(locale, "E-posta", "Email")}
              </div>
              <div className="mt-4 font-display text-[22px] text-ink-50">
                support@yulalab.com
              </div>
              <div className="mt-3 text-sm text-ink-300">
                {text(locale, "E-posta taslağını açar; mesajı sen gönderirsin", "Opens an email draft; you send the message")}
              </div>
            </a>

            <Link
              href="/contact"
              className="group block rounded-[3px] border border-[color:var(--yula-hairline)] bg-[color:var(--yula-surface-raised)] p-6 transition-colors focusable"
            >
              <div className="font-mono text-[11px] tracking-widest uppercase text-ink-400">
                {text(locale, "Genel iletişim", "General contact")}
              </div>
              <div className="mt-4 font-display text-[22px] text-ink-50 flex items-center gap-2">
                {text(locale, "İletişim sayfası", "Contact page")}
                <ArrowUpRight size={14} strokeWidth={2} className="arrow-nudge" />
              </div>
              <div className="mt-3 text-sm text-ink-300">
                {text(locale, "Basın · ortaklık · diğer", "Press · partnerships · other")}
              </div>
            </Link>
          </div>

          <CopyAddress
            address="support@yulalab.com"
            labels={{
              copy: text(locale, "Adresi kopyala", "Copy address"),
              copied: text(locale, "Adres kopyalandı.", "Address copied."),
              failed: text(locale, "Adres kopyalanamadı. Senin için seçildi; buradan kendin kopyalayabilirsin.", "The address could not be copied. It is selected for you, so you can copy it yourself."),
            }}
          />

          <nav className="mt-14" aria-label={text(locale, "Ürüne özel sorular", "Product questions")} data-testid="support-product-nav">
            <ul className="flex flex-wrap gap-x-6 gap-y-1 text-[16px] text-ink-100">
              {products.map((product) => (
                <li key={product.slug}>
                  <ProductSectionLink slug={product.slug}>{product.name}</ProductSectionLink>
                </li>
              ))}
            </ul>
          </nav>

          {/* FAQ */}
          <div className="mt-14">
            <div className="font-mono text-[11px] tracking-widest uppercase text-ink-400 mb-6">
              {text(locale, "Sıkça sorulanlar", "Frequently asked")}
            </div>
            <div className="space-y-8">
              {/* Explain product scope before the store/account workflows below. */}
              <FAQ
                id="general-motion-apps"
                linkLabel={linkLabel}
                q={text(locale, "Motion uygulamaları (Choreia · Lissom · Gravita · JabLab · Ostinato) için de aynısı geçerli mi?", "Is this also true for the Motion apps (Choreia · Lissom · Gravita · JabLab · Ostinato)?")}
                a={`${motionPublished} ${accountName(locale, text(locale, "Motion uygulamaları isteğe bağlı tek bir hesabı paylaşır; bir uygulama ücretsiz ders sunuyorsa bunlar hesap açmadan kullanılabilir. Yayımlanmış bir uygulamada her kursun ilk dersleri ücretsizdir; uygulamaya göre sayılar proje sayfalarında yazar. Uygulama üyeliği o uygulamadaki ücretli dersleri açar; Motion+ yalnız onu sunan Motion uygulamalarında geçerlidir ve Ostinato'da sunulmaz. Uygun yeni aboneler 14 günlük ücretsiz denemeyle başlar. Abonelik App Store üzerinden ve uygulama orada sunuluyorsa Google Play üzerinden alınır, fiyat mağazada gösterilir. Canlı kamera koçluğu bu sürümde kapalıdır; öz bildirimli ilerleme kamera beceri puanı değildir. Ostinato'nun gitar kursunda isteğe bağlı, cihaz belleğinde işlenen tek nota gözlemi vardır; sen başlatır ve mikrofon izni verirsin. Hesap silme bütün Motion hesabını etkiler; diğer uygulamalar çevrimiçi silme kaydını denetlediklerinde o hesaba ait yerel geçmişlerini temizler. Diğer Yula Lab ürünlerinde akış farklı olabilir.", "The Motion apps share one optional account; where an app offers free lessons, they can be used without an account. The first lessons of every course are free in a published app; the numbers for each app are on its project page. An app membership opens the paid lessons in that app; Motion+ applies only in Motion apps that offer it and is not offered in Ostinato. Eligible new subscribers start with a 14-day free trial. Subscriptions are bought through the App Store and, where an app is offered there, Google Play, and the price is shown in the store. Live camera coaching is off in this release; self-reported progress is not a camera skill score. Ostinato's guitar course offers optional single-note observation processed in device memory; you choose to start it and grant microphone permission. Account deletion affects the whole Motion account; other apps clear that account's local history when they can check the online deletion receipt. Other Yula Lab products may have different flows."))}`}
                links={[{ href: "/privacy/motion", label: text(locale, "Motion gizlilik bilgileri", "Motion privacy information") }]}
              />
              <FAQ
                id="general-cancel"
                linkLabel={linkLabel}
                q={text(locale, "Aboneliğimi nasıl iptal ederim?", "How do I cancel my subscription?")}
                a={text(locale, "Abonelik Apple App Store veya Google Play üzerinden yönetilir. iOS: Ayarlar > [Adın] > Abonelikler. Android: Play Store > Profil > Ödemeler ve abonelikler > Abonelikler. Buradan istediğin zaman iptal edebilirsin; mevcut dönem sonuna kadar kullanım devam eder.", "Subscriptions are managed via Apple App Store or Google Play. iOS: Settings > [Your name] > Subscriptions. Android: Play Store > Profile > Payments & subscriptions > Subscriptions. Cancel anytime there; access continues until the end of the current period.")}
              />
              <FAQ
                id="general-delete-account"
                linkLabel={linkLabel}
                q={text(locale, "Hesabımı nasıl silerim?", "How do I delete my account?")}
                a={accountName(locale, text(locale, "Motion için uygulamada Hesap > Hesabı sil yolunu kullan; uygulamaya erişemiyorsan support@yulalab.com adresine Motion hesabı silme talebi gönder. Motion ortak hesabı bütün Motion uygulamalarında silinir; diğer ürünlerde kapsam farklıdır. Braavolabs’ta başka üyeleri olan çalışma alanı kayıtları kalabilir. LifeOS için hesap ve veri silme kapsamını aşağıdaki bağlantıdan incele. Aboneliği iptal etmek ayrı bir işlemdir.", "For Motion, use Account > Delete account in the app, or email support@yulalab.com to request deletion if you cannot access the app. The shared Motion account is deleted across all Motion apps; other products have different scopes. In Braavolabs, workspace records can remain when other members still belong to that workspace. For LifeOS, check the account and data deletion scope using the link below. Cancel subscriptions separately."))}
                links={[
                  { href: "/delete-account/motion", label: accountName(locale, text(locale, "Motion hesap ve veri silme", "Motion account and data deletion")) },
                  { href: "/delete-account/lifeos", label: text(locale, "LifeOS hesap ve veri silme", "LifeOS account and data deletion") },
                  { href: "https://www.braavolabs.com/legal/account-deletion", label: text(locale, "Braavolabs hesabını silme", "Delete your Braavolabs account") },
                ]}
              />
              <FAQ
                id="general-refund"
                linkLabel={linkLabel}
                q={text(locale, "Geri ödeme alabilir miyim?", "Can I get a refund?")}
                a={text(locale, "Abonelik ödemeleri Apple ve Google tarafından yönetildiği için geri ödemeler de onların üzerinden işlenir. Apple için reportaproblem.apple.com, Google için play.google.com/store/account/orderhistory üzerinden talep gönderebilirsin. Mağaza kararlarına müdahalemiz yoktur; ancak bir tartışma olursa biz de inceleyip destek olmaya çalışırız.", "Because Apple and Google manage subscription payments, refunds also go through them. For Apple use reportaproblem.apple.com; for Google use play.google.com/store/account/orderhistory. We cannot override store decisions, but if there's a dispute we'll review and try to help.")}
                links={[
                  { href: "https://reportaproblem.apple.com", label: text(locale, "Apple geri ödeme talebi", "Request an Apple refund") },
                  { href: "https://play.google.com/store/account/orderhistory", label: text(locale, "Google Play sipariş geçmişi", "Google Play order history") },
                ]}
              />
              <FAQ
                id="general-data"
                linkLabel={linkLabel}
                q={text(locale, "Verim güvende mi?", "Is my data safe?")}
                a={text(locale, "Ürünlerin gizlilik bilgilerini aşağıdaki bağlantıdan okuyabilirsin. İletişim TLS ile şifrelenir. LifeOS veritabanının şifreli saklama kapsamı uygulama sürümüne ve platforma bağlıdır; ek dosyalar ve bulut kopyaları ayrı değerlendirilir. Motion ürünleri için uygulama ve sürüme özgü kapsam ayrı açıklanır.", "You can read the product privacy information using the link below. Traffic is TLS-encrypted. The encrypted-storage coverage of the LifeOS database depends on the app version and platform; attachments and cloud copies have separate scopes. The scope for Motion products is described separately by app and version.")}
                links={[{ href: "/privacy", label: text(locale, "Gizlilik politikaları", "Privacy policies") }]}
              />
              <FAQ
                id="general-bug"
                linkLabel={linkLabel}
                q={text(locale, "Bir hata buldum, nereye bildiririm?", "I found a bug — where do I report it?")}
                a={text(locale, "support@yulalab.com adresine ürün adı, cihaz modeli, işletim sistemi, uygulama sürümü, beklenen ve gerçek sonuç ile tekrar oluşturma adımlarını yaz. Ekran görüntüsündeki kişisel bilgileri kapat; şifre, token veya özel kayıt gönderme.", "Email support@yulalab.com with the product, device, operating system, app version, expected and actual results, and steps to reproduce. Redact personal information in screenshots; do not send passwords, tokens or private records.")}
              />
              <FAQ
                id="general-several-devices"
                linkLabel={linkLabel}
                q={text(locale, "Birden fazla cihazda kullanabilir miyim?", "Can I use it on multiple devices?")}
                a={text(locale, "Aynı mağaza hesabıyla birden fazla cihaz kullanmak, aile üyeleriyle satın alma paylaşımından farklıdır. Yeni cihazda satın alırken kullandığın mağaza hesabıyla giriş yap; erişim görünmüyorsa satın alımları geri yükleme seçeneğini kullan veya bize yaz. Google Play Aile Kitaplığı uygulama içi satın almaları paylaşmaz. Apple'da aile paylaşımı yalnız uygun satın alma ve abonelikler için geçerlidir; satın alma ekranındaki koşulları kontrol et.", "Using several devices with the same store account is different from sharing purchases with family members. Sign in on the new device with the store account used for the purchase; if access is missing, use the restore-purchases option or contact us. Google Play Family Library does not share in-app purchases. On Apple, family sharing applies only to eligible purchases and subscriptions; check the terms shown when purchasing.")}
                links={[
                  { href: "https://support.apple.com/en-us/108107", label: text(locale, "Apple aile abonelikleri", "Apple family subscriptions") },
                  { href: `https://support.google.com/googleplay/answer/7007852?hl=${encodeURIComponent(locale)}`, label: text(locale, "Google Play Aile Kitaplığı", "Google Play Family Library") },
                ]}
              />
              <FAQ
                id="general-platforms"
                linkLabel={linkLabel}
                q={text(locale, "Hangi platformları destekliyorsunuz?", "Which platforms do you support?")}
                a={text(locale, "Yayımlanmış iPhone sürümlerinde Braavolabs iOS 17.0+, LifeOS iOS 16.0+ gerektirir. İndirilebilir sürümler ve mağaza bağlantıları ilgili ürün sayfasında yer alır. Android, iPad ve tablet uyumluluğu ürün ve sürüme göre değişir; indirmeden önce mağaza sayfasındaki cihaz gereksinimlerini kontrol et.", "The published iPhone versions require iOS 17.0+ for Braavolabs and iOS 16.0+ for LifeOS. Available releases and store links are listed on each product page. Android, iPad, and tablet compatibility varies by product and release; check the device requirements on the store listing before downloading.")}
                links={[{ href: "/projects", label: text(locale, "Ürünler ve indirme bağlantıları", "Products and download links") }]}
              />
            </div>
          </div>

          {/* WEB-038: product questions, from src/data/support-faq.ts: each product page's own FAQ and the help entries in the same file. */}
          <div className="mt-20" data-testid="support-product-faq">
            <div className="font-mono text-[11px] tracking-widest uppercase text-ink-400 mb-6">
              {text(locale, "Ürüne özel sorular", "Product questions")}
            </div>
            <div className="space-y-12">
              {products.map((product) => (
                <section key={product.slug} id={product.slug} tabIndex={-1} data-product={product.slug} aria-label={product.name} className="outline-none">
                  <h2 className="font-display font-semibold text-[22px] text-ink-50 mb-4">{product.name}</h2>
                  <div className="space-y-8">
                    {product.items.map((item) => (
                      <FAQ
                        key={item.id}
                        id={helpAnchor(product.slug, item.id)}
                        linkLabel={linkLabel}
                        product={product.name}
                        q={localized(item.question, locale)}
                        a={accountName(locale, localized(item.answer, locale))}
                        links={item.links?.map(({ href, label }) => ({ href, label: localized(label, locale) }))}
                      />
                    ))}
                  </div>
                </section>
              ))}
            </div>
          </div>

          <div className="mt-20 pt-10 border-t border-white/10">
            <div className="mt-4">
              <a
                href={supportHref}
                className="inline-flex items-center gap-2 rounded-full bg-ink-50 text-ink-900 pl-5 pr-4 py-3 text-[14px] font-medium hover:bg-ink-100 transition-colors focusable"
              >
                support@yulalab.com
                <ArrowUpRight size={14} strokeWidth={2} className="arrow-nudge" />
              </a>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}

function FAQ({ id, q, a, links = [], linkLabel, product }: { id: string; q: string; a: string; links?: { href: string; label: string }[]; linkLabel: string; product?: string }) {
  // Several products share a question ("How do I cancel my subscription?"), so the spoken name carries the product.
  const linkName = [linkLabel, product, q].filter(Boolean).join(": ");
  return (
    <details id={id} className="group">
      <summary className="focusable cursor-pointer list-none flex items-start justify-between gap-4 py-3 border-b border-white/[0.06] hover:border-white/15 transition-colors">
        <span className="font-display font-semibold text-[18px] text-ink-100 group-hover:text-ink-50">
          {q}
        </span>
        <span aria-hidden className="font-mono text-[12px] text-ink-400 group-open:rotate-45 transition-transform mt-1.5">+</span>
      </summary>
      <div className="mt-4 whitespace-pre-line text-[15px] leading-[1.7] text-ink-300">{a}</div>
      {links.length > 0 && (
        <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-[15px] text-ink-100">
          {links.map(({ href, label }) => (
            <li key={href}>
              {href.startsWith("/") ? (
                <Link href={href} className="inline-flex min-h-11 items-center underline underline-offset-4 focusable">{label}</Link>
              ) : (
                <a href={href} className="inline-flex min-h-11 items-center underline underline-offset-4 focusable">{label}</a>
              )}
            </li>
          ))}
        </ul>
      )}
      {/* SectionLink, not a plain anchor: the router ignores Back to a history entry it does not know. */}
      <SectionLink href={`#${id}`} prefetch={false} aria-label={linkName} className="mt-2 inline-flex min-h-11 items-center text-[13px] text-ink-400 underline underline-offset-4 hover:text-ink-100 focusable">
        {linkLabel}
      </SectionLink>
    </details>
  );
}
