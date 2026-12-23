import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { PRESS_USE_RULES_APPROVED, pressPageEnabled } from "@/data/press";
import { pressText } from "@/data/press-texts";
import { company } from "@/data/company";
import { text } from "@/lib/localized";
import { PressView } from "@/components/press/PressView";
import { localeAlternates } from "@/i18n/locales";
import { notFoundMetadata } from "@/lib/not-found-metadata";
import type { Locale } from "@/lib/types";
import { withShareCard } from "@/lib/share-card";

type PageProps = { params: Promise<{ locale: string }> };

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { locale } = await params;
  if (!pressPageEnabled()) return notFoundMetadata(locale as Locale);
  const t = pressText(locale);
  return withShareCard(locale, {
    title: t.title,
    description: text(locale, company.shortDescription.tr, company.shortDescription.en),
    alternates: {
      canonical: locale === "tr" ? "/press" : `/${locale}/press`,
      languages: localeAlternates("/press"),
    },
  });
}

export default async function PressPage({ params }: PageProps) {
  const { locale } = await params;
  // Switch OFF: a real 404, as for any unknown address.
  if (!pressPageEnabled()) notFound();
  setRequestLocale(locale);
  return <PressView locale={locale} email={company.contact.email} rulesApproved={PRESS_USE_RULES_APPROVED} />;
}
