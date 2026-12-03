import { localeAlternates } from "@/i18n/locales";
import { text } from "@/lib/localized";
import type { Metadata } from "next";
import { setRequestLocale } from "next-intl/server";
import { useLocale } from "next-intl";
import { Link } from "@/i18n/navigation";
import { EyebrowChip } from "@/components/common/EyebrowChip";
import { company } from "@/data/company";
import { GlassSheen } from "@/components/common/GlassSheen";

const LAST_UPDATED = "2026-12-03";
const LAST_MEASURED = "2026-12-01";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const isTR = locale === "tr";
  return {
    title: text(locale, "Erişilebilirlik Beyanı", "Accessibility Statement"),
    description: text(locale, "yulalab.com'un erişilebilirlik hedefi, ölçülenler, bilinen sınırlar ve bize ulaşma yolu.", "How accessible yulalab.com aims to be: the target standard, what we measured, known limits and how to reach us."),
    alternates: {
      canonical: isTR ? "/accessibility" : `/${locale}/accessibility`,
      languages: localeAlternates("/accessibility"),
    },
  };
}

export default async function AccessibilityPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <Accessibility />;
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
            ← {text(locale, "Ana sayfa", "Home")}
          </Link>

          <div className="mt-6">
            <EyebrowChip>{text(locale, "Erişilebilirlik", "Accessibility")}</EyebrowChip>
          </div>

          <h1 className="mt-6 font-display font-extrabold text-ink-50 leading-[0.96] tracking-tightest text-[40px] sm:text-[52px] md:text-[60px]">
            {text(locale, "Erişilebilirlik Beyanı", "Accessibility Statement")}
          </h1>

          <div className="mt-4 font-mono text-[11px] tracking-widest uppercase text-ink-400">
            {text(locale, "Son güncelleme", "Last updated")}: {LAST_UPDATED}
            {" · "}
            {text(locale, "Son ölçüm", "Last measured")}: {LAST_MEASURED}
          </div>

          <p className="mt-6 text-[15.5px] leading-[1.75] text-ink-300">
            {text(locale, "Yula Lab, yulalab.com'un yardımcı teknoloji kullananlar dahil mümkün olduğunca çok kişi tarafından kullanılabilmesini ister. Bu sayfa neyi hedeflediğimizi, neyi ölçtüğümüzü ve neyi henüz denemediğimizi açıkça söyler.", "Yula Lab wants yulalab.com to be usable by as many people as possible, including people who rely on assistive technology. This page says plainly what we aim for, what we have measured and what we have not tested yet.")}
          </p>

          <div className="mt-10 text-[15.5px] leading-[1.75] text-ink-200 space-y-8">
            <Section title={text(locale, "1. Hedef standart", "1. Target standard")}>
              <p>
                {text(locale, "WCAG 2.2 AA düzeyini hedefliyoruz. Bu bir hedeftir; her sayfanın bunu şimdiden karşıladığı anlamına gelmez.", "We aim for WCAG 2.2 level AA. This is a target, not a statement that every page already meets it.")}
              </p>
            </Section>

            <Section title={text(locale, "2. Kapsam", "2. Scope")}>
              <p>
                {text(locale, "Bu beyan, yulalab.com sitesini sunulduğu 14 dilin tamamında kapsar. Mobil uygulamaları kapsamaz.", "This statement covers the yulalab.com website in all 14 languages it is offered in. It does not cover the mobile apps.")}
              </p>
            </Section>

            <Section title={text(locale, "3. Ne ölçtük", "3. What we measured")}>
              <p>
                {text(locale, "2026-12-01 tarihinde 186 sayfa ve dil birleşimi üzerinde koşulan otomatik axe testi 0 ciddi ya da kritik sorun buldu. Lighthouse erişilebilirlik puanları 99 ile 100 arasındaydı.", "On 2026-12-01, an automated axe test run over 186 page and language combinations found 0 serious or critical issues. Lighthouse accessibility scores were between 99 and 100.")}
              </p>
              <p className="mt-3">
                {text(locale, "Otomatik araçlar olası sorunların yalnızca bir kısmını bulur. Bu sonuçlar, yardımcı teknoloji kullanan kişilerin yapacağı denemenin yerini tutmaz.", "Automated tools find only part of the possible problems. These results do not replace testing by people who use assistive technology.")}
              </p>
            </Section>

            <Section title={text(locale, "4. Bilinen sınırlar", "4. Known limits")}>
              <p>
                {text(locale, "3B sahne bir ekran okuyucuyla denenmedi ve kapsamlı bir ekran okuyucu incelemesi henüz yapılmadı. Ana sayfa, 3B sahneye alternatif olarak 2B doğrusal bir deneyim sunar.", "The 3D scene has not been tried with a screen reader, and a full screen reader review has not been done yet. The home page offers a 2D linear experience as an alternative to the 3D scene.")}
              </p>
            </Section>

            <Section title={text(locale, "5. Geri bildirim ve iletişim", "5. Feedback and contact")}>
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

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h2 className="font-display font-bold text-ink-50 text-[22px] md:text-[24px] mb-3">
        {title}
      </h2>
      <div>{children}</div>
    </section>
  );
}
