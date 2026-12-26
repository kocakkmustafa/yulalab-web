import { contentPage } from "@/components/journey/content";
import { LinkedHeading } from "@/components/journey/LinkedHeading";
import { localeAlternates, localePath } from "@/i18n/locales";
import { keepDates } from "@/lib/locale-format";
import { text } from "@/lib/localized";
import type { Metadata } from "next";
import { setRequestLocale } from "next-intl/server";
import { useLocale } from "next-intl";
import { Link } from "@/i18n/navigation";
import { EyebrowChip } from "@/components/common/EyebrowChip";
import { company } from "@/data/company";
import { GlassSheen } from "@/components/common/GlassSheen";
import { withShareCard } from "@/lib/share-card";

const LAST_UPDATED = "2026-12-03";
const LAST_MEASURED = "2026-12-01";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  return withShareCard(locale, {
    title: text(locale, "Erişilebilirlik Beyanı", "Accessibility Statement"),
    description: text(locale, "yulalab.com'un erişilebilirlik hedefi, ölçülenler, bilinen sınırlar ve bize ulaşma yolu.", "How accessible yulalab.com aims to be: the target standard, what we measured, known limits and how to reach us."),
    alternates: {
      canonical: localePath(locale, "/accessibility"),
      languages: localeAlternates("/accessibility"),
    },
  });
}

export default async function AccessibilityPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  return contentPage(<Accessibility />);
}

function Accessibility() {
  const locale = useLocale();

  return (
    <div className="page-enter relative">
      <GlassSheen />
      <div className="ambient" aria-hidden />
      <section className="relative pt-32 pb-16 lg:pt-40">
        <div className="max-w-3xl mx-auto px-6 lg:px-10">
          <Link
            href="/"
            className="font-mono text-[11px] tracking-widest uppercase text-ink-400 hover:text-ink-200 link-wipe"
          >
            <span aria-hidden className="inline-block rtl:-scale-x-100">←</span> {text(locale, "Ana sayfa", "Home")}
          </Link>

          <div className="mt-6">
            <EyebrowChip>{text(locale, "Erişilebilirlik", "Accessibility")}</EyebrowChip>
          </div>

          <h1 className="mt-6 font-display font-extrabold text-ink-50 leading-[0.96] tracking-tightest text-[40px] sm:text-[52px] md:text-[60px]">
            {text(locale, "Erişilebilirlik Beyanı", "Accessibility Statement")}
          </h1>

          <div className="mt-4 font-mono text-[11px] tracking-widest uppercase text-ink-400">
            {text(locale, "Son güncelleme", "Last updated")}: <time dateTime={LAST_UPDATED}>{LAST_UPDATED}</time>
            {" · "}
            {text(locale, "Son ölçüm", "Last measured")}: <time dateTime={LAST_MEASURED}>{LAST_MEASURED}</time>
          </div>

          <p className="mt-6 text-[15.5px] leading-[1.75] text-ink-300">
            {text(locale, "Yula Lab, yulalab.com'un yardımcı teknoloji kullananlar dahil mümkün olduğunca çok kişi tarafından kullanılabilmesini ister. Bu sayfa neyi hedeflediğimizi, neyi ölçtüğümüzü ve neyi henüz denemediğimizi açıkça söyler.", "Yula Lab wants yulalab.com to be usable by as many people as possible, including people who rely on assistive technology. This page says plainly what we aim for, what we have measured and what we have not tested yet.")}
          </p>

          <div className="mt-10 text-[15.5px] leading-[1.75] text-ink-200 space-y-8">
            <Section id="target-standard" title={text(locale, "1. Hedef standart", "1. Target standard")}>
              <p>
                {text(locale, "WCAG 2.2 AA düzeyini hedefliyoruz. Bu bir hedeftir; her sayfanın bunu şimdiden karşıladığı anlamına gelmez.", "We aim for WCAG 2.2 level AA. This is a target, not a statement that every page already meets it.")}
              </p>
            </Section>

            <Section id="scope" title={text(locale, "2. Kapsam", "2. Scope")}>
              <p>
                {text(locale, "Bu beyan yulalab.com sitesini kapsar; site 14 dilde sunulur. Mobil uygulamaları kapsamaz.", "This statement covers the yulalab.com website, which is offered in 14 languages. It does not cover the mobile apps.")}
              </p>
            </Section>

            <Section id="what-we-measured" title={text(locale, "3. Ne ölçtük", "3. What we measured")}>
              <p>
                {keepDates(text(locale, "2026-12-01 tarihli otomatik denetimde 31 sayfa, üç dilde (Türkçe, İngilizce, Arapça), masaüstü genişliğinde taranıp ciddi ya da kritik bulgu çıkmadı. 3B sahne bu taramanın dışında kaldı. Diğer dillerde ve mobil genişlikte otomatik tarama yapılmadı.", "In the automated audit dated 2026-12-01, 31 pages were scanned in three languages (Turkish, English, Arabic) at desktop width, and no serious or critical findings came up. The 3D scene was left out of that scan. No automated scan was run in the other languages or at mobile width."), locale)}
              </p>
              <p className="mt-3">
                {text(locale, "Otomatik denetim sorunların yalnızca bir kısmını yakalar. Bu sonuçlar, yardımcı teknoloji kullanan kişilerin yapacağı denemenin yerini tutmaz.", "An automated audit catches only part of the problems. These results do not replace testing by people who use assistive technology.")}
              </p>
            </Section>

            <Section id="known-limits" title={text(locale, "4. Bilinen sınırlar", "4. Known limits")}>
              <p>
                {text(locale, "Elle denetim ve ekran okuyucu turu henüz yapılmadı; 3B sahne bir ekran okuyucuyla denenmedi. Ana sayfadaki 3B sahnede, 2B doğrusal görünüme geçiren bir düğme bulunur.", "A manual review and a screen reader walkthrough have not been done yet, and the 3D scene has not been tried with a screen reader. The 3D scene on the home page has a button that switches to a 2D linear view.")}
              </p>
            </Section>

            <Section id="contact" title={text(locale, "5. Geri bildirim ve iletişim", "5. Feedback and contact")}>
              <p>
                {text(locale, "Sitede bir engelle karşılaşırsanız lütfen bize yazın; sayfayı, dilinizi ve kullandığınız yardımcı teknolojiyi belirtin.", "If you meet a barrier on the site, please write to us and tell us the page, your language and the assistive technology you use.")}
                <br />
                {text(locale, "E-posta", "Email")}:{" "}
                <a href={`mailto:${company.contact.email}`} className="link-wipe text-ink-50">
                  {company.contact.email}
                </a>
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
