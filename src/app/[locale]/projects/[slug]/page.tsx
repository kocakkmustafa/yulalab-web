import { localized } from "@/lib/localized";
import { localeAlternates } from "@/i18n/locales";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { getProjectBySlug, getProjectSlugs } from "@/data/projects";
import { metaDescription } from "@/data/seo-meta";
import { ProductPage } from "@/components/projects/ProductPage";
import { routing } from "@/i18n/routing";
import { notFoundMetadata } from "@/lib/not-found-metadata";
import type { Locale } from "@/lib/types";
import { withShareCard } from "@/lib/share-card";

type PageProps = {
  params: Promise<{ locale: string; slug: string }>;
};

export async function generateStaticParams() {
  const slugs = getProjectSlugs();
  return routing.locales.flatMap((locale) =>
    slugs.map((slug) => ({ locale, slug })),
  );
}

export async function generateMetadata({
  params,
}: PageProps): Promise<Metadata> {
  const { locale, slug } = await params;
  const project = getProjectBySlug(slug);
  const lang = locale as Locale;
  if (!project) return notFoundMetadata(lang);
  return withShareCard(locale, {
    title: project.name,
    // 120–160 characters from the product's own description (WEB-025); the tagline alone was <50.
    description: metaDescription(localized(project.description, lang), [
      localized(project.short, lang),
      localized(project.tagline, lang),
    ]),
    alternates: {
      canonical: locale === "tr" ? `/projects/${slug}` : `/${locale}/projects/${slug}`,
      languages: localeAlternates(`/projects/${slug}`),
    },
  }, {
    title: `${project.name} — ${localized(project.tagline, lang)}`,
    description: localized(project.description, lang),
    image: `/og/projects/${slug}.png`,
  });
}

export default async function ProjectPage({ params }: PageProps) {
  const { locale, slug } = await params;
  setRequestLocale(locale);
  const project = getProjectBySlug(slug);
  if (!project) notFound();

  return <ProductPage project={project} />;
}
