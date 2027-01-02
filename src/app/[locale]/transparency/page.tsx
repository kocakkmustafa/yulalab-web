import { localeAlternates, localePath } from "@/i18n/locales";
import type { Metadata } from "next";
import { setRequestLocale, getTranslations } from "next-intl/server";
import { useLocale, useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import {
  ArrowUpRight,
  Receipt,
  Lock,
  Cpu,
  ShieldCheck,
} from "@/components/common/icons";
import { EyebrowChip } from "@/components/common/EyebrowChip";
import { StaggerWords } from "@/components/common/StaggerWords";
import { getProjectBySlug } from "@/data/projects";
import { company } from "@/data/company";
import type { Locale, ProductPublicRecord, ProjectConfig } from "@/lib/types";
import { GlassSheen } from "@/components/common/GlassSheen";
import { ProofCard } from "@/components/common/ProofCard";
import { publicRegistry } from "@/data/public-registry";
import { VERIFIED_CLAIM_STATES } from "@/lib/public-registry";
import { siteOrigin } from "@/lib/site-origin";
import { DevelopmentPreviewSection } from "@/components/projects/DevelopmentPreviewSection";
import { developmentPreviews } from "@/data/product-presentations";
import { text } from "@/lib/localized";
import { brandInk } from "@/lib/brand-ink";
import { lifecycleRows } from "@/lib/operating-system";
import { withShareCard } from "@/lib/share-card";

/**
 * Short public summaries of the architecture decisions that shape this site
 * (ADR-004 §8 #3, founder decision 2026-11-09). Full texts stay in the
 * source repository; nothing here goes beyond what those records state.
 */
const ADR_SUMMARIES = [
  {
    id: "adr-003",
    title: "ADR-003",
    tr: "Masaüstünde 3D sahne, mobilde statik görünüm varsayılandır.",
    en: "Desktop gets the 3D scene; mobile defaults to a static view.",
  },
  {
    id: "adr-004",
    title: "ADR-004",
    tr: "Site bilgi mimarisi: dört niyet kapısı, işlevsel bir ürün katmanı ve yalnız bu sayfada ürün bazlı kanıt kayıtları. Ayrı bir kanıt defteri rotası kurulmaz.",
    en: "Site information architecture: four intent gates, a functional product layer, and per-product evidence records on this page only. No separate ledger route is built.",
  },
] as const;

// WEB-180-B: nothing on this page depends on the clock. A claim card shows only the
// evidence kind and the verification date; the timed statement, figure, scope and
// source live in the registry (/portfolio-registry.json), never in frozen HTML.

/**
 * Claims that were never stated in the present tense (planned / prototype /
 * unknown, or not marked publishable) get no card. Decided from the record
 * alone, with no clock, so the output cannot change with the date.
 */
function isListed(claim: ProductPublicRecord["claims"][number]): boolean {
  if (claim.claimState && !VERIFIED_CLAIM_STATES.includes(claim.claimState)) return false;
  const declared = claim.claimState !== undefined || claim.publishableAsPresentTense !== undefined;
  if (declared && !(claim.claimState && claim.publishableAsPresentTense === true)) return false;
  return true;
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "transparency" });
  return withShareCard(locale, {
    title: t("title"),
    description: t("intro"),
    alternates: {
      canonical: localePath(locale, "/transparency"),
      languages: localeAlternates("/transparency"),
    },
  });
}

export default async function TransparencyPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <Transparency />;
}

type PillarSlug = "braavolabs" | "lifeos";

const PILLAR_ICONS = {
  braavolabs: Receipt,
  lifeos: Lock,
} as const;

const PILLAR_DETAIL_ICONS = {
  braavolabs: ShieldCheck,
  lifeos: Cpu,
} as const;

function Transparency() {
  const t = useTranslations("transparency");
  const tc = useTranslations("common");
  const locale = useLocale() as Locale;

  const pillars: PillarSlug[] = ["braavolabs", "lifeos"];
  const tp = useTranslations("product");
  const ts = useTranslations("studio");
  // Every registry record gets a block (and a #<slug> anchor) so the product
  // pages can always deep-link; a record without claims says so in words.
  const records = publicRegistry.map((record) => ({
    record,
    // Withheld (planned/prototype/unknown) claims belong on status labels, not here.
    claims: record.claims.filter(isListed),
  }));
  const lifecycle = lifecycleRows();
  const registryHref = `${siteOrigin()}/portfolio-registry.json`;

  return (
    <div className="page-enter relative">
      <GlassSheen />
      <div className="ambient" aria-hidden />
      <div aria-hidden className="absolute inset-x-0 top-0 h-[60vh] pointer-events-none">
        <div
          className="absolute inset-0"
          style={{
            background:
              "radial-gradient(ellipse 80% 60% at 50% 0%, rgba(195,244,0,0.05), transparent 70%)",
          }}
        />
      </div>

      {/* HERO */}
      <section className="relative max-w-3xl mx-auto px-6 lg:px-10 pt-32 lg:pt-40 pb-12">
        <EyebrowChip>{t("eyebrow")}</EyebrowChip>
        <h1 className="mt-8 font-display font-extrabold text-ink-50 leading-[0.98] tracking-tightest text-[44px] sm:text-[60px] md:text-[72px]">
          <StaggerWords text={t("title")} />
        </h1>
        <p className="mt-8 text-[17px] leading-[1.7] text-ink-300 max-w-[60ch]">
          {t("intro")}
        </p>
      </section>

      {/* STATUS SUMMARY — every figure derives from the registry; hidden when it is empty */}
      {records.length > 0 ? (
        <section
          className="narrow-check relative max-w-3xl mx-auto px-6 lg:px-10 pt-4 pb-4"
          aria-labelledby="status-summary-heading"
          data-testid="status-summary"
        >
          <h2
            id="status-summary-heading"
            className="font-mono text-[11px] tracking-widest uppercase text-ink-400 mb-5"
          >
            {text(locale, "Durum özeti", "Status summary")}
          </h2>
          <dl className="narrow-one grid grid-cols-2 sm:grid-cols-4 gap-4">
            {lifecycle
              .filter((row) => row.count > 0)
              .map((row) => (
                <div key={row.key} className="glass p-4" data-testid={`summary-${row.key}`}>
                  <dt className="font-mono text-[10.5px] tracking-widest uppercase text-ink-400">
                    {text(locale, row.labelTr, row.labelEn)}
                  </dt>
                  <dd className="mt-1 font-display text-3xl font-semibold text-ink-50">{row.count}</dd>
                </div>
              ))}
          </dl>
          <p className="mt-4 text-[13px] leading-relaxed text-ink-400">
            {text(
              locale,
              "Sayılar ürün kayıtlarından hesaplanır; elle yazılmaz.",
              "Counts are computed from the product records, not typed by hand.",
            )}
          </p>
        </section>
      ) : null}

      {/* PROMISE */}
      <section className="relative max-w-3xl mx-auto px-6 lg:px-10 pt-8 pb-4">
        <div className="font-mono text-[11px] tracking-widest uppercase text-ink-400 mb-5">
          {t("promiseEyebrow")}
        </div>
        <p className="font-display text-[26px] md:text-[32px] leading-[1.25] tracking-tight text-ink-50 max-w-[32ch]">
          {t("promiseBody")}
        </p>
      </section>

      {/* THREE PILLARS */}
      <section className="relative max-w-7xl mx-auto px-6 lg:px-10 pt-20 pb-8">
        <div className="font-mono text-[11px] tracking-widest uppercase text-ink-400 mb-5">
          {t("pillarsEyebrow")}
        </div>
        <h2 className="font-display text-3xl md:text-4xl font-semibold tracking-tightest text-ink-50 mb-12 max-w-[24ch]">
          {t("pillarsTitle")}
        </h2>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {pillars.map((slug) => {
            const project = getProjectBySlug(slug);
            if (!project) return null;
            return (
              <PillarCard
                key={slug}
                slug={slug}
                project={project}
                locale={locale}
                label={t(`pillars.${slug}.label`)}
                title={t(`pillars.${slug}.title`)}
                claim={t(`pillars.${slug}.claim`)}
                proof={t(`pillars.${slug}.proof`)}
                detailLabel={t(`pillars.${slug}.detailLabel`)}
                detailBody={t(`pillars.${slug}.detailBody`)}
                cta={t("readMore")}
              />
            );
          })}
        </div>
      </section>

      {/* WHAT YOU DO NOT GIVE UP */}
      <section className="relative max-w-3xl mx-auto px-6 lg:px-10 pt-24 pb-8">
        <div className="font-mono text-[11px] tracking-widest uppercase text-ink-400 mb-5">
          {t("guaranteeEyebrow")}
        </div>
        <h2 className="font-display text-3xl md:text-4xl font-semibold tracking-tightest text-ink-50 mb-8">
          {t("guaranteeTitle")}
        </h2>
        <ul className="space-y-4">
          {(["dataOwnership", "noTraining", "noAds", "exitRight"] as const).map(
            (key) => (
              <li
                key={key}
                className="glass flex items-start gap-3 p-5"
              >
                <span
                  className="mt-0.5 inline-flex items-center justify-center w-7 h-7 rounded-md"
                  style={{
                    background: "rgba(195,244,0,0.10)",
                    border: "1px solid rgba(195,244,0,0.35)",
                  }}
                >
                  <ShieldCheck size={14} strokeWidth={2} className="text-ink-50" />
                </span>
                <div>
                  <div className="font-display font-semibold text-ink-50 text-[16px]">
                    {t(`guarantees.${key}.title`)}
                  </div>
                  <div className="text-[14px] leading-relaxed text-ink-300 mt-1">
                    {t(`guarantees.${key}.body`)}
                  </div>
                </div>
              </li>
            ),
          )}
        </ul>
      </section>

      {/* PRODUCT RECORDS — evidence kind and verification date per claim, moved here
          from the product pages (founder decision 2026-10-31). */}
      <section className="relative max-w-7xl mx-auto px-6 lg:px-10 pt-24 pb-8" aria-labelledby="product-records-heading">
        <h2 id="product-records-heading" className="font-mono text-[11px] tracking-widest uppercase text-ink-400 mb-10">
          {tp("claimsHeading")}
        </h2>
        <div className="space-y-14">
          {records.map(({ record, claims }) => {
            const row = lifecycle.find((r) => r.key === record.lifecycle);
            return (
              <div key={record.slug} id={record.slug} className="scroll-mt-28">
                <div className="mb-6 flex flex-wrap items-baseline gap-x-4 gap-y-1">
                  <h3 className="font-display text-2xl font-semibold tracking-tight text-ink-50">
                    {record.name}
                  </h3>
                  {row ? (
                    <span className="font-mono text-[11px] tracking-widest uppercase text-ink-400">
                      {text(locale, row.labelTr, row.labelEn)}
                    </span>
                  ) : null}
                </div>
                {claims.length > 0 ? (
                  <>
                    <ul role="list" className="grid grid-cols-1 md:grid-cols-2 gap-4 list-none p-0 m-0">
                      {claims.map((claim) => (
                        <ProofCard key={claim.id} claim={claim} locale={locale} />
                      ))}
                    </ul>
                    <p className="mt-3 font-mono text-[10.5px] tracking-[0.1em] uppercase text-ink-300">
                      <a
                        href={registryHref}
                        target="_blank"
                        rel="noreferrer"
                        className="underline underline-offset-2 hover:text-ink-100 focusable"
                      >
                        {text(locale, "kaynak", "source")}
                      </a>
                    </p>
                  </>
                ) : (
                  <p className="text-[14.5px] leading-relaxed text-ink-300" data-testid="no-claims">
                    {text(locale, "Henüz kaynaklı iddia yok.", "No sourced claim yet.")}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* Dated development captures, moved here from the product pages
          (founder review 2026-11-01): they document a build at a date, so they
          belong with the evidence, not with the finished-product pages. */}
      <section className="relative max-w-7xl mx-auto px-6 lg:px-10 pt-8 pb-8">
        {Object.keys(developmentPreviews).map((slug) => (
          <div key={slug}>
            <h3 className="mt-10 font-display text-2xl font-semibold tracking-tight text-ink-50">
              {getProjectBySlug(slug)?.name ?? slug}
            </h3>
            <DevelopmentPreviewSection slug={slug} locale={locale} />
          </div>
        ))}
      </section>

      {/* ADR SUMMARIES */}
      <section className="relative max-w-3xl mx-auto px-6 lg:px-10 pt-16 pb-8" aria-labelledby="adr-heading" data-testid="adr-summaries">
        <h2 id="adr-heading" className="font-mono text-[11px] tracking-widest uppercase text-ink-400 mb-3">
          {text(locale, "Mimari kararlar", "Architecture decisions")}
        </h2>
        <p className="mb-6 text-[14px] leading-relaxed text-ink-400">
          {text(
            locale,
            "Kısa özetler; tam metinler kaynak kod deposunda durur.",
            "Short summaries; the full texts live in the source repository.",
          )}
        </p>
        <div className="space-y-4">
          {ADR_SUMMARIES.map((adr) => (
            <article key={adr.id} id={adr.id} className="glass p-5 scroll-mt-28">
              <h3 className="font-display text-[17px] font-semibold text-ink-50">{adr.title}</h3>
              <p className="mt-2 text-[14.5px] leading-relaxed text-ink-300">{text(locale, adr.tr, adr.en)}</p>
            </article>
          ))}
        </div>
      </section>

      {/* WHAT WE DO NOT PROMISE — this wording appears only on /studio and here (ADR-004 §8 #2) */}
      <section className="relative max-w-3xl mx-auto px-6 lg:px-10 pt-8 pb-8" aria-labelledby="nopromise-heading">
        <h2 id="nopromise-heading" className="font-display text-2xl font-semibold tracking-tight text-ink-50">
          {ts("noPromiseTitle")}
        </h2>
        <p data-testid="transparency-nopromise" className="mt-3 text-[14.5px] leading-relaxed text-ink-300">
          {ts("noPromiseBody")}
        </p>
      </section>

      {/* CTA */}
      <section className="narrow-check relative max-w-3xl mx-auto px-6 lg:px-10 pt-20 pb-32">
        <div className="glass p-7 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-5">
          <div className="min-w-0">
            <div className="font-mono text-[11px] tracking-widest uppercase text-ink-400 mb-2">
              {t("ctaEyebrow")}
            </div>
            <div className="font-display text-2xl font-semibold text-ink-50 tracking-tight max-w-[28ch]">
              {t("ctaTitle")}
            </div>
            <div className="text-sm text-ink-300 mt-2">
              {t("ctaBody")} — {company.contact.email}
            </div>
          </div>
          <Link
            href="/manifesto"
            className="narrow-pad self-start sm:self-auto inline-flex items-center gap-2 rounded-full border border-white/15 px-5 py-2.5 text-[13.5px] hover:border-white/30 hover:bg-white/[0.04] transition-colors focusable"
          >
            {tc("readManifesto")}{" "}
            <ArrowUpRight size={14} strokeWidth={2} className="arrow-nudge" />
          </Link>
        </div>
      </section>
    </div>
  );
}

function PillarCard({
  slug,
  project: p,
  locale,
  label,
  title,
  claim,
  proof,
  detailLabel,
  detailBody,
  cta,
}: {
  slug: PillarSlug;
  project: ProjectConfig;
  locale: Locale;
  label: string;
  title: string;
  claim: string;
  proof: string;
  detailLabel: string;
  detailBody: string;
  cta: string;
}) {
  const Icon = PILLAR_ICONS[slug];
  const DetailIcon = PILLAR_DETAIL_ICONS[slug];
  return (
    <div
      className="glass group p-6 flex flex-col"
      style={{ borderColor: `${p.brand.primary}1F` }}
    >
      <div className="flex items-center justify-between">
        <span
          className="inline-flex items-center justify-center w-10 h-10 rounded-lg"
          style={{
            background: p.brand.gradient,
            boxShadow:
              "inset 0 1px 0 rgba(255,255,255,0.25), inset 0 -10px 18px rgba(0,0,0,0.35)",
          }}
        >
          <Icon size={18} strokeWidth={2} className="text-black/80" />
        </span>
        <span
          className="font-mono text-[10.5px] tracking-widest uppercase"
          data-brand-fg="true"
          style={brandInk(p.brand, 87)}
        >
          {label}
        </span>
      </div>

      <h3 className="mt-6 font-display text-2xl font-semibold tracking-tight text-ink-50">
        {p.name}
      </h3>
      <div className="mt-1 text-sm text-ink-400">{title}</div>

      <p className="mt-5 text-[15.5px] leading-relaxed text-ink-200">{claim}</p>

      <div className="glass mt-5 p-4">
        <div className="flex items-start gap-2.5">
          <DetailIcon
            size={15}
            strokeWidth={2}
            className="mt-0.5 shrink-0 text-ink-200"
          />
          <div>
            <div
              className="font-mono text-[10px] tracking-widest uppercase mb-1"
              data-brand-fg="true"
              style={brandInk(p.brand, 80)}
            >
              {detailLabel}
            </div>
            <div className="text-[13.5px] leading-relaxed text-ink-300">
              {detailBody}
            </div>
          </div>
        </div>
      </div>

      <div className="mt-4 text-[13px] text-ink-300 font-mono">{proof}</div>

      <Link
        href={`/projects/${slug}`}
        className="mt-6 inline-flex items-center gap-2 text-[13.5px] text-ink-100 self-start link-wipe focusable"
        data-brand-fg="true"
        style={brandInk(p.brand)}
      >
        {cta} {p.name}
        <ArrowUpRight size={14} strokeWidth={2} className="arrow-nudge" />
      </Link>

      {/* avoid unused-var TS error when locale is not consumed */}
      <span hidden>{locale}</span>
    </div>
  );
}
