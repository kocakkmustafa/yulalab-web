import { localized } from "@/lib/localized";
import { useLocale, useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { FooterWordmark } from "./FooterWordmark";
import { XLogo, Linkedin, Instagram, ArrowUpRight } from "@/components/common/icons";
import { company } from "@/data/company";
import { projects } from "@/data/projects";
import { MEASUREMENT_TEXTS } from "@/data/measurement-choice-texts";
import { CHOICE_PATH, activePurposes } from "@/lib/measurement-choice";
import { siteDate } from "@/lib/public-registry";
import type { Locale } from "@/lib/types";
import { FOOTER_LEGAL_NAV, FOOTER_TRUST_NAV, SOCIAL_LABEL, visibleFooterCompanyNav } from "./nav-config";

// Mobile touch targets: 44px rows; desktop keeps the compact list.
const LINK_ROWS = "[&_a]:inline-flex [&_a]:items-center max-md:[&_a]:min-h-[44px]";

const SOCIAL_ICON = { x: XLogo, linkedin: Linkedin, instagram: Instagram } as const;

export function Footer({ studioEnabled }: { studioEnabled: boolean }) {
  const t = useTranslations("footer");
  const tHeader = useTranslations("header");
  const locale = useLocale() as Locale;
  const year = siteDate(new Date()).slice(0, 4);
  const emailBreakAt = company.contact.email.indexOf("@") + 1;

  return (
    <footer data-site-footer="true" data-reveal className="mt-32 border-t border-hairline">
      <div className="foot-top">
       <div className="foot-cols">
        <div className="col-span-2 md:col-span-1">
          <span className="font-display text-2xl font-semibold">Yula Lab</span>
          <p className="foot-claim">
            {t("tagline")}
          </p>
          <div className="foot-row">
          <div className="foot-head">
            {t("location")}
          </div>
          <div className="flex items-center gap-1">
            {(Object.entries(company.socials) as [keyof typeof SOCIAL_ICON, string][]).map(
              ([key, href]) => {
                const Icon = SOCIAL_ICON[key];
                if (!Icon) return null;
                return (
                  <a
                    key={key}
                    href={href}
                    target="_blank"
                    rel="noreferrer"
                    aria-label={SOCIAL_LABEL[key]}
                    className="focusable foot-icon"
                  >
                    <Icon size={16} />
                  </a>
                );
              },
            )}
          </div>
          </div>
        </div>

        <div className="break-any">
          <div className="foot-label">
            {t("founderHeading")}
          </div>
          <div className="text-sm text-ink-200">{company.founder.name}</div>
          <div className="text-sm text-ink-300 mt-1">
            {localized(company.founder.role, locale)}
          </div>
        </div>
       </div>
        <div className="foot-end">
          {([["/contact", t("navContact")], ["/support", t("navSupport")]] as const).map(([href, label]) => (
            <Link key={href} href={href} className="focusable foot-social">
              <span>{label}</span>
              <span aria-hidden="true" className="foot-ring">
                <ArrowUpRight size={14} strokeWidth={1.6} />
              </span>
            </Link>
          ))}
        </div>
      </div>
      <div className="foot-nav">
        <div className="footer-links">
        <div>
            <div className="foot-label">
              {t("projectsHeading")}
            </div>
            <ul className={`flex flex-col gap-2.5 max-md:gap-0 text-sm text-ink-200 ${LINK_ROWS}`}>
              {projects.map((p) => (
                <li key={p.slug}>
                  <Link
                    href={`/projects/${p.slug}`}
                    className="link-wipe focusable"
                  >
                    {p.name}
                  </Link>
                </li>
              ))}
            </ul>
          </div>

          <div>
            <div className="foot-label">
              {t("companyHeading")}
            </div>
            <ul className={`flex flex-col gap-2.5 max-md:gap-0 text-sm text-ink-200 lg:grid lg:grid-flow-col lg:grid-rows-6 lg:!gap-x-10 lg:!gap-y-0 ${LINK_ROWS}`}>
              {visibleFooterCompanyNav({ studioEnabled }).map((item) => (
                <li key={item.href}>
                  <Link
                    href={item.href as "/"}
                    prefetch={false}
                    className="link-wipe focusable"
                  >
                    {item.ns === "header" ? tHeader(item.key) : t(item.key)}
                  </Link>
                </li>
              ))}
              <li>
                {/* `overflow-wrap: anywhere`, not Tailwind's `break-words`
                    (`break-word`): only `anywhere` also shrinks the element's
                    min-content width, which is what a fixed-width grid column
                    measures. Measured at 320px — this 19-character address
                    needed 152px inside a 116px column and pushed the whole
                    document 12px wide, so every page scrolled sideways on the
                    narrowest supported viewport. */}
                <a
                  href={`mailto:${company.contact.email}`}
                  className="link-wipe focusable [overflow-wrap:anywhere]"
                >
                  {company.contact.email.slice(0, emailBreakAt)}
                  <wbr />
                  {company.contact.email.slice(emailBreakAt)}
                </a>
              </li>
            </ul>
          </div>

          <div>
            <div className="foot-label">
              {t("legalHeading")}
            </div>
            <ul className={`flex flex-col gap-2.5 max-md:gap-0 text-sm text-ink-200 ${LINK_ROWS}`}>
              {FOOTER_LEGAL_NAV.map((item) => (
                <li key={item.href}>
                  <Link href={item.href} className="link-wipe focusable">{t(item.key)}</Link>
                </li>
              ))}
              {FOOTER_TRUST_NAV.map((item) => (
                <li key={item.href}>
                  {/* Static file: a plain anchor, no locale prefix (see FOOTER_TRUST_NAV). */}
                  <a href={item.href} className="link-wipe focusable">{t(item.key)}</a>
                </li>
              ))}
              {/* Opens the choice on this page (MeasurementChoice.tsx); without JavaScript it is a page of its own. */}
              {activePurposes().length > 0 ? (
                <li>
                  <a href={`${CHOICE_PATH}?lang=${locale}`} rel="nofollow" data-measurement-choice="" className="link-wipe focusable">
                    {MEASUREMENT_TEXTS[locale].settings}
                  </a>
                </li>
              ) : null}
            </ul>
          </div>

        </div>
        <div
          className="foot-sign"
          style={{ fontFamily: "var(--font-sans), system-ui, sans-serif" }}
        >
          ©{year} Yula Lab
        </div>
      </div>
      {/* Closing wordmark: the brand drawn as one oversized outline that runs
          edge to edge and is cut by the bottom bar, the way the reference's
          footer ends. Decorative; the readable brand sits in the first column.
          It draws itself stroke by stroke when the footer is first seen. */}
      <FooterWordmark />
      <div className="border-t border-hairline">
        <div className="px-[clamp(24px,3.5vw,50px)] py-6 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 max-md:justify-center text-[12px] text-ink-300 [overflow-wrap:anywhere]">
          <div>
            {company.legalName}. {t("rights")}
          </div>
          <span aria-hidden="true" className="md:hidden">·</span>
          <div className="font-mono tracking-[0.1em] uppercase">{t("version")}</div>
        </div>
      </div>
    </footer>
  );
}
