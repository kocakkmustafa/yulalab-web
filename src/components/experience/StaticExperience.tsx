"use client";

import { localePath } from "@/i18n/locales";
/* eslint-disable @next/next/no-img-element -- registry captures do not publish
   dimensions; native images preserve each file's intrinsic aspect ratio. */
import Image from "next/image";
import { useTranslations } from "next-intl";
import { TrackedLink } from "@/components/common/TrackedLink";
import { IMAGE_DIMENSIONS } from "@/data/image-dimensions";
import type { ExperienceCopy, ExperienceProduct } from "./types";
import {
  AfterHeader,
  ExperienceClosingContent,
  ExperienceHeader,
  ProofLedger,
  useExperienceSiteDate,
} from "./ExperienceOverlay";
import styles from "./Experience.module.css";
import { StellaContent } from "./StellaContent";

type StaticExperienceProps = {
  copy: ExperienceCopy;
  products: ExperienceProduct[];
  soundEnabled: boolean;
  onSoundToggle: () => void;
  /** Small-screen opt-in to the 3D journey; hidden by CSS above 767 px. */
  onOpen3d?: () => void;
  /** The visitor asked for 3D and it could not start: say so, keep the linear view. */
  open3dFailed?: boolean;
};

/** Complete linear rendering for reduced motion and WebGL/context failure. */
export function StaticExperience({
  copy,
  products,
  soundEnabled,
  onSoundToggle,
  onOpen3d,
  open3dFailed = false,
}: StaticExperienceProps) {
  const today = useExperienceSiteDate();
  const t = useTranslations("header");

  return (
    <div className={styles.staticExperience} data-experience-static="true">
      {/* The page's skip link leads to <main>, and this header stands inside it. The script that goes on past the header
          (AfterHeader) is missing here, so a second link does it. */}
      <noscript>
        <a href="#experience-content" className="skip-link">{t("skipToContent")}</a>
      </noscript>
      <ExperienceHeader
        copy={copy}
        soundEnabled={soundEnabled}
        onSoundToggle={onSoundToggle}
      />
      <AfterHeader copy={copy} />

      <section id="experience-hero" tabIndex={-1} className={styles.staticHero}>
        <p className={styles.kicker}>{copy.hero.eyebrow}</p>
        <h1>{copy.hero.title}</h1>
        <p className={styles.staticLede}>{copy.hero.lede}</p>
        <a href={localePath(copy.locale, "/consulting")} data-pill="" className={styles.productLink}>{copy.navigation.consulting} <span aria-hidden="true">↗</span></a>
        <p className={styles.staticNotice}>{copy.hero.notice}</p>
        <TrackedLink
          href="#experience-portfolio"
          event="home_primary_cta"
          data-pill="" className={styles.productLink}
        >
          {copy.hero.scroll}
          <span aria-hidden="true">↘</span>
        </TrackedLink>
        {open3dFailed ? (
          <p
            id="open3d-failed"
            tabIndex={-1}
            className={styles.open3dFailed}
            data-open-3d-failed="true"
          >
            {copy.ui.open3dFailed}
          </p>
        ) : onOpen3d ? (
          <button
            type="button"
            className={styles.open3d}
            data-open-3d="true"
            onClick={onOpen3d}
          >
            {copy.ui.open3d}
          </button>
        ) : null}
        <p className={styles.fallbackNotice}>
          <span>{copy.fallback.label}</span>
          {copy.fallback.reason}
        </p>
      </section>

      <section id="experience-portfolio" tabIndex={-1} aria-labelledby="static-experience-portfolio-title" className={styles.staticSection}>
        <header className={styles.staticSectionHeading}>
          <p className={styles.kicker}>{copy.portfolio.kicker}</p>
          <h2 id="static-experience-portfolio-title">{copy.navigation.projects}</h2>
        </header>
        <div className={styles.staticProducts}>
          {products.map((product, index) => {
            const media = product.screenshots.length ? product.screenshots : product.developmentPreviews ?? [];
            const development = product.screenshots.length === 0 && Boolean(product.developmentPreviews?.length);
            return (
            <article key={product.slug} id={`experience-product-${product.slug}`} tabIndex={-1} className={styles.staticProduct}>
              <div className={styles.productMeta}>
                <span>{String(index + 1).padStart(2, "0")} / {String(products.length).padStart(2, "0")}</span>
                <span>{product.category}</span>
              </div>
              {product.lifecycleLabel ? (
                <div className={styles.lifecycleRow}>
                  <span data-lifecycle={product.lifecycle}>{product.lifecycleLabel}</span>
                </div>
              ) : null}
              <h3>{product.name}</h3>
              <p className={styles.productTagline}>{product.tagline}</p>
              <p className={styles.productShort}>{product.short}</p>

              {media.length > 0 ? (
                <div className={styles.staticScreenshots}>
                  {media.map((shot) => {
                    // Intrinsic size reserves the box before the lazy image arrives.
                    const size = IMAGE_DIMENSIONS[shot.path];
                    return (
                    <figure key={shot.path}>
                      <img
                        src={shot.path}
                        alt={shot.alt}
                        width={size?.width}
                        height={size?.height}
                        loading="lazy"
                        decoding="async"
                      />
                      <figcaption>
                        {development ? <strong>{shot.captureKind === "onboarding" ? copy.ui.firstStartDevelopmentView : copy.ui.inAppDevelopmentView}</strong> : null}
                        <span>{shot.sourceBuild}</span>
                        <time dateTime={shot.capturedAt}>{shot.capturedAt}</time>
                      </figcaption>
                    </figure>
                    );
                  })}
                </div>
              ) : (
                <div className={styles.staticResearchSurface}>
                  {/* The source icons are 1-1.6 MB store masters; serve a 144px rendition. */}
                  {product.icon ? <Image src={product.icon} alt="" width={144} height={144} sizes="144px" style={{ objectFit: "contain" }} /> : <span aria-hidden="true">{product.monogram}</span>}
                  {product.lifecycleLabel ? <strong>{product.lifecycleLabel}</strong> : null}
                </div>
              )}

              <TrackedLink
                href={product.href}
                event="product_primary_cta"
                product={product.slug}
                data-pill="" className={styles.productLink}
              >
                {product.ctaLabel}
                <span aria-hidden="true">↗</span>
              </TrackedLink>

              <div className={styles.staticProof}>
                <h4>{copy.proof.title}</h4>
                <ProofLedger copy={copy} product={product} today={today} />
              </div>
            </article>
            );
          })}
        </div>
      </section>

      <section id="experience-proof" tabIndex={-1} aria-labelledby="static-experience-proof-title" className={`${styles.staticSection} ${styles.staticManifesto}`}>
        <p className={styles.kicker}>{copy.proof.kicker}</p>
        <h2 id="static-experience-proof-title">{copy.proof.title}</h2>
        <p>{copy.fallback.reason}</p>
      </section>

      <section id="experience-manifesto" tabIndex={-1} aria-labelledby="static-experience-mission-title" className={`${styles.staticSection} ${styles.staticManifesto}`}>
        <article>
          <p className={styles.kicker}>{copy.mission.kicker}</p>
          <h2 id="static-experience-mission-title">{copy.mission.title}</h2>
          <p>{copy.mission.sub}</p>
        </article>
        <article id="experience-vision" tabIndex={-1}>
          <p className={styles.kicker}>{copy.vision.kicker}</p>
          <h2>{copy.vision.title}</h2>
          <p>{copy.vision.body}</p>
        </article>
      </section>

      <section id="experience-values" tabIndex={-1} aria-labelledby="static-experience-values-title" className={styles.staticSection}>
        <header className={styles.staticSectionHeading}>
          <p className={styles.kicker}>{copy.values.kicker}</p>
          <h2 id="static-experience-values-title">{copy.values.title}</h2>
        </header>
        <div className={styles.staticValues}>
          {copy.values.items.map((value, index) => (
            <article key={value.title}>
              <span>{String(index + 1).padStart(2, "0")}</span>
              <h3>{value.title}</h3>
              <p>{value.description}</p>
            </article>
          ))}
        </div>
      </section>

      {products.find((product) => product.slug === "lifeos") ? (
        <section id="experience-stella" tabIndex={-1} aria-labelledby="static-experience-stella-title" className={styles.staticStella}>
          <StellaContent
            product={products.find((product) => product.slug === "lifeos") as ExperienceProduct}
            headingId="static-experience-stella-title"
          />
        </section>
      ) : null}

      <section id="experience-closing" tabIndex={-1} aria-labelledby="static-experience-closing-title" className={styles.staticClosing}>
        <ExperienceClosingContent copy={copy} headingId="static-experience-closing-title" />
      </section>
    </div>
  );
}

export default StaticExperience;
