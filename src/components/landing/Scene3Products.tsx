import type { getTranslations } from "next-intl/server";
import { localePath } from "@/i18n/locales";
import { projects } from "@/data/projects";
import { localized } from "@/lib/localized";
import { FLAGSHIP_SLUGS, demoSlotOf } from "./scene3-products";

type Translate = Awaited<ReturnType<typeof getTranslations>>;

/**
 * Body of scene 3 (WEB-P0-03d): the three flagship products. Each cell has one
 * human-outcome sentence (the product record's own tagline, in the page
 * language), a demo slot labelled by what it really is, a link to that product's
 * records on /transparency (WEB-180-B: no timed "verified" badge or count in
 * frozen HTML; the page never reads the clock), and a link to the product page. The other five products stay reachable
 * through the product index link. Server rendered, no script, no animation.
 */
export function Scene3Products({
  t,
  locale,
}: {
  t: Translate;
  locale: string;
  /** Accepted for caller compatibility; ignored (the output must not depend on the clock). */
  now?: Date;
}) {
  return (
    <div data-scene3-body="true" className="mt-12">
      <ul role="list" aria-label={t("scene3.listLabel")} className="grid min-w-0 gap-3 md:grid-cols-3 md:gap-4">
        {FLAGSHIP_SLUGS.map((slug) => {
          const project = projects.find((p) => p.slug === slug);
          if (!project) throw new Error(`Scene 3: missing product ${slug}`);
          const slot = demoSlotOf(slug, project);
          return (
            <li
              key={slug}
              data-scene3-cell={slug}
              className="home-product"
            >
              <h3 className="font-display text-xl font-semibold">{project.name}</h3>
              <p className="mt-3 text-base text-ink-100">
                {localized(project.tagline, locale)}
              </p>
              <div
                data-scene3-demo={slot}
                className="home-demo"
              >
                <p className="home-tag">
                  {t("scene3.demoHeading")}
                </p>
                <p className="mt-1 text-sm text-ink-50 md:mt-2">{t(`scene3.demo.${slot}`)}</p>
              </div>
              <p className="mt-3 home-tag md:mt-4">
                {t("scene3.proofHeading")}
              </p>
              <p className="mt-1 text-sm text-ink-300">
                <a
                  href={localePath(locale, `/transparency#${slug}`)}
                  data-scene3-proof-link={slug}
                  className="focusable home-link"
                >
                  {t("doors.inspect.transparency")}
                </a>
              </p>
              <a
                href={localePath(locale, `/projects/${slug}`)}
                data-scene3-go={slug}
                className="focusable mt-auto home-link pt-2"
              >
                {t("scene3.go", { name: project.name })}
              </a>
            </li>
          );
        })}
      </ul>
      <p className="mt-8">
        <a
          href={localePath(locale, "/projects")}
          data-scene3-all="true"
          className="focusable home-link"
        >
          {t("scene3.allProducts")}
        </a>
      </p>
    </div>
  );
}
