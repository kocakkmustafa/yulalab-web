import Image from "next/image";
import { useLocale, useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { Link } from "@/i18n/navigation";
import { ArrowUpRight } from "@/components/common/icons";
import { TrackedLink } from "@/components/common/TrackedLink";
import { brandInk } from "@/lib/brand-ink";
import { localized } from "@/lib/localized";
import { storeSlotsOf } from "@/lib/store-slots";
import type { Locale, ProjectConfig } from "@/lib/types";
import { workingFirst } from "./order";
import { ShowLinkedProduct } from "./ShowLinkedProduct";
import styles from "./journey.module.css";

/**
 * YL-104 (W4), only in a build with NEXT_PUBLIC_JOURNEY_PAGES=1: the products as large rows, what works first.
 * The whole list is in the HTML and is plain links; the only script leads an older `?katman=` address to its row.
 * The pictures are the real app icons, in the small sizes made at build; they load late and with low priority,
 * so nothing new stands before the first view.
 */
export function JourneyProjects({ projects, intro, scene }: { projects: readonly ProjectConfig[]; intro: string; scene?: ReactNode }) {
  const t = useTranslations("projectsIndex");
  const tStatus = useTranslations("status");
  const locale = useLocale() as Locale;
  return (
    <div className={`page-enter ${styles.page}`} data-journey="projects">
      {scene}
      <header className={styles.head}>
        <p className={styles.label}>{t("eyebrow")}</p>
        <h1>{t("title")}</h1>
        <p>{intro}</p>
      </header>
      {workingFirst(projects).map(({ state, items }) => {
        const works = state === "live" || state === "beta";
        return (
          <section key={state} aria-labelledby={`state-${state}`} data-state={state} className={`${styles.group} ${works ? styles.works : styles.quiet}`}>
            <h2 id={`state-${state}`} className={styles.label}>{tStatus(state)}</h2>
            <ul role="list" className={styles.list}>
              {items.map((product) => (
                <li key={product.slug} id={product.slug} data-journey-row={product.slug} data-brand-var style={brandInk(product.brand)} className={styles.row}>
                  <Image src={`/projects/${product.slug}/icon-512.webp`} alt="" width={200} height={200} sizes={works ? "(min-width: 640px) 200px, 120px" : "72px"} loading="lazy" fetchPriority="low" className={styles.icon} />
                  <div className={styles.text}>
                    <h3 className={styles.name}>
                      <Link href={`/projects/${product.slug}`}>{product.name}</Link>
                    </h3>
                    <p className={styles.label}>{tStatus(state)} · {localized(product.category, locale)}</p>
                    <p className={styles.tagline}>{localized(product.tagline, locale)}</p>
                    <Stores product={product} />
                  </div>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      <ShowLinkedProduct slugs={projects.map(({ slug }) => slug)} />
    </div>
  );
}

function Stores({ product }: { product: ProjectConfig }) {
  const tStatus = useTranslations("status");
  const slots = storeSlotsOf(product);
  if (!slots?.length) return null;
  return (
    <ul role="list" className={styles.stores}>
      {slots.map(({ kind, name, href }) => (
        <li key={kind} data-store={kind}>
          {href ? (
            <TrackedLink href={href} event="store_outbound" product={product.slug} target="_blank" rel="noreferrer" aria-label={`${name}: ${product.name}`}>
              {name}
              <ArrowUpRight size={12} strokeWidth={2} />
            </TrackedLink>
          ) : (
            <span>{name} · {tStatus("comingSoon")}</span>
          )}
        </li>
      ))}
    </ul>
  );
}
