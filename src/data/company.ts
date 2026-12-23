import type { CompanyConfig } from "@/lib/types";
import { LEGAL_PLACES } from "@/data/legal-places";
import { LEGAL_TEXT_DAY } from "@/data/legal-steps";
import { PRIVACY_NOTICE_LIVE } from "@/data/privacy-notice-switch";
import { normalizeLocale } from "@/i18n/locales";
import { text } from "@/lib/localized";

export const company: CompanyConfig = {
  name: "Yula Lab",
  legalName: "Yula Lab",
  // Founder decision 2026-10-29: sole proprietorship without a registered trade name; the site
  // publishes the support email only (no postal address, phone or tax details).
  publisher: {
    controller: "Mustafa Kaan Koçak (Yula Lab)",
    businessType: { tr: "şahıs işletmesi", en: "sole proprietorship" },
    country: "Türkiye",
  },
  tagline: {
    tr: "Geleceğin ürünlerini bugün tasarlıyoruz.",
    en: "We design tomorrow's products today.",
  },
  shortDescription: {
    tr: "Yula Lab, yapay zeka ve veri odaklı, insanın hayatını sadeleştiren ürünler tasarlayan bağımsız bir ürün laboratuvarıdır. Her projemiz; estetik, etik ve etki üçgeninde inşa edilir.",
    en: "Yula Lab is an independent product lab designing AI-native, data-driven products that simplify everyday life — each crafted at the intersection of aesthetics, ethics, and impact.",
  },
  vision: {
    tr: "İnsanların hayatını anlamlı şekilde iyileştiren, yapay zekanın en iyi yanlarını gündelik hayata taşıyan bir ürün ailesi kurmak.",
    en: "Build a family of products that meaningfully improves human life by bringing the best of AI into everyday hands.",
  },
  mission: {
    tr: "Her ürünümüzde şeffaf metodoloji, sade tasarım ve gerçek bir kullanıcı yararını birleştiren bir mühendislik kültürü inşa etmek; yapay zekayı abartmadan, doğru yerde, doğru zamanda kullanmak.",
    en: "Build an engineering culture that combines transparent methodology, minimal design and real user value in every product — using AI exactly where it helps, never just because it can.",
  },
  values: [
    {
      title: { tr: "Şeffaflık", en: "Transparency" },
      description: {
        tr: "Kara kutu yok. Modellerimizin nasıl karar verdiğini, hangi veriden öğrendiğini açıkça paylaşırız.",
        en: "No black boxes. We show how our models decide and what data they learn from.",
      },
    },
    {
      title: { tr: "Sadelik", en: "Craft" },
      description: {
        tr: "Az ama özenli. Her ekran, her etkileşim üzerinde uğraşıldığını hisseder.",
        en: "Less, but with care. Every screen and interaction feels deliberately crafted.",
      },
    },
    {
      title: { tr: "Gizlilik", en: "Privacy" },
      description: {
        tr: "Veri sahibi kullanıcıdır. Tasarımlarımız bunu varsayımdan değil, mimariden başlatır.",
        en: "The user owns their data. Our designs start from architecture, not afterthought.",
      },
    },
    {
      title: { tr: "Bilim", en: "Science" },
      description: {
        tr: "Trende değil, kanıta yaslanırız. Doğrulanmış yöntemler, ölçülebilir sonuçlar.",
        en: "We lean on evidence, not trends. Validated methods, measurable outcomes.",
      },
    },
  ],
  founder: {
    name: "Mustafa Kaan Koçak",
    role: { tr: "Kurucu & Laboratuvar Lideri", en: "Founder & Lab Lead" },
    email: "support@yulalab.com",
  },
  contact: {
    email: "support@yulalab.com",
    consultingEmail: "yula@yulalab.com",
  },
  socials: {
    // linkedin: temporarily removed — the /company/yulalab page 404s
    // (verified 2026-07-23, DEFTER Y-004). Restore once it's live.
    x: "https://x.com/yulalab",
    instagram: "https://instagram.com/yulalab",
  },
};

/** Published data-controller line: the confirmed controller, prefixed by the legal name unless it already names it. */
export const CONTROLLER_LINE = company.publisher.controller.includes(company.legalName)
  ? company.publisher.controller
  : `${company.legalName} — ${company.publisher.controller}`;

/**
 * Provider / data-controller line with the business type, as shown in the legal pages' contact sections. With `before`, as it
 * stood until that day.
 */
export function providerLine(locale: string, before?: string): string {
  const { tr, en } = company.publisher.businessType;
  const line = `${CONTROLLER_LINE} — ${text(locale, tr, en)}`;
  const more = PRIVACY_NOTICE_LIVE && !(before && LEGAL_TEXT_DAY && before <= LEGAL_TEXT_DAY) ? LEGAL_PLACES.line1?.[normalizeLocale(locale) ?? "en"] : undefined;
  return more ? `${line}. ${more}` : line;
}
