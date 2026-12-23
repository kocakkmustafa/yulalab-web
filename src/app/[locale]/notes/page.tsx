import { contentPage } from "@/components/journey/content";
import { LinkedHeading } from "@/components/journey/LinkedHeading";
import { localeAlternates } from "@/i18n/locales";
import { localized } from "@/lib/localized";
import type { Metadata } from "next";
import { setRequestLocale, getTranslations } from "next-intl/server";
import { useLocale, useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { EyebrowChip } from "@/components/common/EyebrowChip";
import { StaggerWords } from "@/components/common/StaggerWords";
import { notes } from "@/data/notes";
import { feedPath } from "@/app/rss/feed";
import type { Locale } from "@/lib/types";
import { GlassSheen } from "@/components/common/GlassSheen";
import { withShareCard } from "@/lib/share-card";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "notes" });
  return withShareCard(locale, {
    title: t("title"),
    description: t("intro"),
    alternates: {
      canonical: locale === "tr" ? "/notes" : `/${locale}/notes`,
      languages: localeAlternates("/notes"),
      // Notes exist in Turkish and English only; every other language reads the English text.
      types: { "application/rss+xml": feedPath(locale === "tr" ? "tr" : "en") },
    },
  });
}

export default async function NotesPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  return contentPage(<Notes />);
}

function Notes() {
  const t = useTranslations("notes");
  const locale = useLocale() as Locale;

  return (
    <div className="page-enter relative">
      <GlassSheen />
      <div className="ambient" aria-hidden />
      <section className="max-w-3xl mx-auto px-6 lg:px-10 pt-32 lg:pt-40 pb-12">
        <EyebrowChip>{t("eyebrow")}</EyebrowChip>
        <h1 className="mt-7 font-display font-extrabold text-ink-50 leading-[0.96] tracking-tightest text-[40px] sm:text-[56px] md:text-[68px]">
          <StaggerWords text={t("title")} />
        </h1>
        <p className="mt-7 max-w-[58ch] text-[16.5px] leading-[1.65] text-ink-300">
          {t("intro")}
        </p>
      </section>

      <section className="max-w-3xl mx-auto px-6 lg:px-10 pb-24 space-y-10">
        {notes.map((note) => (
          <article
            key={note.slug}
            id={note.slug}
            className="scroll-mt-28 rounded-2xl border border-hairline bg-surface p-7"
          >
            <time
              dateTime={note.date}
              className="font-mono text-[11px] tracking-widest uppercase text-ink-400"
            >
              {note.date}
            </time>
            <LinkedHeading id={`${note.slug}-title`} to={note.slug} className="mt-3 font-display text-xl font-semibold tracking-tight text-ink-50">
              {localized(note.title, locale)}
            </LinkedHeading>
            <p className="mt-2 text-[15px] leading-relaxed text-ink-300">
              {localized(note.body, locale)}
            </p>
            {note.kind === "article" ? (
              <Link
                href={`/notes/${note.slug}`}
                className="mt-4 inline-block text-[14px] text-ink-50 link-wipe focusable"
              >
                {t("readArticle")}
                <span className="sr-only">: {localized(note.title, locale)}</span>
              </Link>
            ) : null}
          </article>
        ))}
      </section>
    </div>
  );
}
