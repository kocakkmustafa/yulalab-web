import { useLocale, useTranslations } from "next-intl";
import { ArrowUpRight } from "@/components/common/icons";
import { TrackedLink } from "@/components/common/TrackedLink";
import { categoriseTarget } from "@/lib/analytics/client";
import { formatDate } from "@/lib/locale-format";
import { localized } from "@/lib/localized";
import type { Locale, ProjectConfig } from "@/lib/types";
import { productExample, type ProductExampleRecord } from "./example";

/** YL-107 (WEB-078): one proven example of use on the product page. Without one on record it draws nothing at all. */
export function ProductExample({ project }: { project: ProjectConfig }) {
  const example = productExample(project);
  return example ? <Example project={project} {...example} /> : null;
}

/**
 * Every label is a word the site already has in 14 languages. The figure and what it covers come from the product
 * record, not from the case. No picture: a case has no field for one, and none may be shown without its right on record.
 */
function Example({ project, study, claim, href }: { project: ProjectConfig } & ProductExampleRecord) {
  const t = useTranslations();
  const locale = useLocale() as Locale;
  /** A text that has no translation yet is shown in English and says so to a screen reader. */
  const words = (tr: string, en: string) => {
    const text = localized({ tr, en }, locale);
    return locale !== "tr" && locale !== "en" && text === en ? <bdi lang="en">{text}</bdi> : text;
  };
  const day = (date: string) => formatDate(new Date(`${date}T00:00:00Z`), locale, { dateStyle: "long", timeZone: "UTC" });
  const label = "font-mono text-[11px] tracking-[0.22em] uppercase text-ink-400";
  const body = "max-w-[62ch] text-[15.5px] leading-[1.75] text-ink-300 text-pretty break-words";
  return (
    <section className="pb-24" aria-labelledby="product-example-heading" data-testid="product-example">
      <p className={label}>{t("footer.navCaseStudies")}</p>
      <h2 id="product-example-heading" className="font-grotesk font-semibold text-[clamp(24px,2.8vw,40px)] leading-[1.16] tracking-tight mb-4 text-pretty">
        {words(study.titleTr, study.titleEn)}
      </h2>
      <p className={`${body} mb-3`}>{words(study.baselineTr, study.baselineEn)}</p>
      <p className={`${body} mb-3`}>{words(study.constraintTr, study.constraintEn)}</p>
      <ul className={`${body} mb-3 list-disc ps-5`}>
        {study.decisions.map((decision) => (
          <li key={`${decision.date}:${decision.summaryEn}`}>
            <time dateTime={decision.date}>{day(decision.date)}</time>: {words(decision.summaryTr, decision.summaryEn)}
          </li>
        ))}
      </ul>
      <dl className="space-y-4">
        <div>
          <dt className={label}>{t("home.scene1.resultLabel")}</dt>
          <dd className={`${body} mt-2`}><bdi>{study.outcome.figure}</bdi> · {words(study.outcome.metricTr, study.outcome.metricEn)}</dd>
          <dd className={`${body} mt-2`}>{words(claim.scopeTr, claim.scopeEn)}</dd>
        </div>
        <div>
          <dt className={label}>{t("home.scene5.fields.learned")}</dt>
          <dd className={`${body} mt-2`}>{words(study.failureTr, study.failureEn)}</dd>
          <dd className={`${body} mt-2`}>{words(study.changedAfterTr, study.changedAfterEn)}</dd>
        </div>
        <div>
          <dt className={label}>{t("notes.sourcesHeading")}</dt>
          {study.artifacts.map((artifact) => (
            <dd key={`${artifact.kind}:${artifact.labelEn}:${artifact.source}`} className={`${body} mt-2`}>{words(artifact.labelTr, artifact.labelEn)}: <bdi className="break-all">{artifact.source}</bdi></dd>
          ))}
          <dd className={`${body} mt-2`}>{words(study.permission.scopeTr, study.permission.scopeEn)}</dd>
          <dd className={`${body} mt-2`}>{t("notes.verifiedOn", { date: day(study.verifiedAt) })}</dd>
        </div>
      </dl>
      <TrackedLink
        href={href}
        event={categoriseTarget(href) === "store" ? "store_outbound" : "product_primary_cta"}
        product={project.slug}
        target="_blank"
        rel="noreferrer"
        className="mt-6 inline-flex min-h-[44px] items-center gap-1.5 underline underline-offset-4 hover:text-ink-50 focusable"
      >
        {project.name}
        <ArrowUpRight size={13} strokeWidth={2} />
      </TrackedLink>
    </section>
  );
}
