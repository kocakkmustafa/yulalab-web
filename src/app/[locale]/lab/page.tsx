import { localeAlternates, localePath } from "@/i18n/locales";
import { keepDates } from "@/lib/locale-format";
import { text } from "@/lib/localized";
import type { Metadata } from "next";
import { setRequestLocale } from "next-intl/server";
import { useLocale } from "next-intl";
import { Link } from "@/i18n/navigation";
import { ArrowUpRight } from "@/components/common/icons";
import { EyebrowChip } from "@/components/common/EyebrowChip";
import { GlassSheen } from "@/components/common/GlassSheen";
import { StaggerWords } from "@/components/common/StaggerWords";
import { notes } from "@/data/notes";
import { portfolioCounts } from "@/lib/operating-system";
import type { Locale } from "@/lib/types";
import { enabledLabDemoIds } from "@/server/lab-demo-flags";
import { LabDemoGrid } from "@/components/lab/LabDemoGrid";
import { withShareCard } from "@/lib/share-card";

/**
 * Lab hub (WEB-UX-05e, 04-design §E6). It only points at records that exist:
 * notes and the operating-system page (the case-study card went with the
 * case-study pages, WEB-034). Nothing here is invented; where a record set is
 * empty the card says so in words.
 */

const TITLE = { tr: "Laboratuvar", en: "Lab" } as const;
const LEDE = {
  tr: "Notlar ve kayıtlar gerçek karar ve kaynaklardandır; demolar, gösterildiği yerde, uydurma veriyle çalışır.",
  en: "Notes and records come from real decisions and sources; demos, where shown, use synthetic data.",
} as const;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  return withShareCard(locale, {
    title: text(locale, TITLE.tr, TITLE.en),
    description: text(locale, LEDE.tr, LEDE.en),
    alternates: {
      canonical: localePath(locale, "/lab"),
      languages: localeAlternates("/lab"),
    },
  });
}

export default async function LabPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <Lab />;
}

function Lab() {
  const locale = useLocale() as Locale;
  const latestNote = notes.reduce<string | null>(
    (latest, n) => (latest === null || n.date > latest ? n.date : latest),
    null,
  );
  const counts = portfolioCounts();
  // Flags are read on the server (WEB-P2-01a); a closed flag drops the card.
  const demoIds = enabledLabDemoIds();

  const cardClass = "glass p-6 flex flex-col";
  const linkClass =
    "mt-5 inline-flex items-center gap-2 self-start text-[13.5px] text-ink-100 link-wipe focusable";

  return (
    <div className="page-enter relative">
      <GlassSheen />
      <div className="ambient" aria-hidden />
      <section className="max-w-3xl mx-auto px-6 lg:px-10 pt-32 lg:pt-40 pb-12">
        <EyebrowChip>{text(locale, TITLE.tr, TITLE.en)}</EyebrowChip>
        <h1 className="mt-7 font-display font-extrabold text-ink-50 leading-[0.96] tracking-tightest text-[40px] sm:text-[56px] md:text-[68px]">
          <StaggerWords text={text(locale, TITLE.tr, TITLE.en)} />
        </h1>
        <p className="mt-7 max-w-[58ch] text-[16.5px] leading-[1.65] text-ink-300">
          {text(locale, LEDE.tr, LEDE.en)}
        </p>
      </section>

      <LabDemoGrid ids={demoIds} />

      <section className="max-w-7xl mx-auto px-6 lg:px-10 pb-24 grid grid-cols-1 lg:grid-cols-2 gap-5">
        <article className={cardClass} data-testid="lab-notes" aria-labelledby="lab-notes-h">
          <h2 id="lab-notes-h" className="font-display text-xl font-semibold tracking-tight text-ink-50">
            {text(locale, "Notlar", "Notes")}
          </h2>
          {notes.length > 0 && latestNote ? (
            <p className="mt-3 text-[15px] leading-relaxed text-ink-300" data-testid="lab-notes-meta">
              {text(locale, "{count} giriş · son giriş {date}", "{count} entries · latest {date}", {
                count: notes.length,
                date: keepDates(latestNote, locale),
              })}
            </p>
          ) : (
            <p className="mt-3 text-[15px] leading-relaxed text-ink-300" data-testid="lab-notes-empty">
              {text(locale, "Henüz not yok.", "No notes yet.")}
            </p>
          )}
          <Link href="/notes" className={linkClass}>
            {text(locale, "Notlara git", "Open notes")}
            <ArrowUpRight size={14} strokeWidth={2} className="arrow-nudge" />
          </Link>
        </article>

        <article className={cardClass} data-testid="lab-os" aria-labelledby="lab-os-h">
          <h2 id="lab-os-h" className="font-display text-xl font-semibold tracking-tight text-ink-50">
            {text(locale, "Nasıl çalışıyoruz", "How we work")}
          </h2>
          {counts.products > 0 ? (
            <p className="mt-3 text-[15px] leading-relaxed text-ink-300" data-testid="lab-os-meta">
              {text(
                locale,
                "{products} ürün kaydı · {claims} iddia · {surfaces} yüzey",
                "{products} product records · {claims} claims · {surfaces} surfaces",
                counts,
              )}
            </p>
          ) : (
            <p className="mt-3 text-[15px] leading-relaxed text-ink-300">
              {text(locale, "Henüz ürün kaydı yok.", "No product records yet.")}
            </p>
          )}
          <Link href="/operating-system" className={linkClass}>
            {text(locale, "Çalışma düzenine git", "See how we work")}
            <ArrowUpRight size={14} strokeWidth={2} className="arrow-nudge" />
          </Link>
        </article>
      </section>
    </div>
  );
}
