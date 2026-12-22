import { getTranslations } from "next-intl/server";
import type { Locale } from "@/lib/types";
import { studioEnabled } from "@/server/studio-surface";
import { HOME_SCENES } from "./home-scenes";
import { Scene1Identity } from "./Scene1Identity";
import { Scene2Difference } from "./Scene2Difference";
import { Scene3Products } from "./Scene3Products";
import { Scene6Trust } from "./Scene6Trust";
import { Scene4Engineering } from "./Scene4Engineering";
import { Scene7Start } from "./Scene7Start";
import { Scene5Lab } from "./Scene5Lab";

/**
 * The seven-scene skeleton of the home page (WEB-P0-03a).
 *
 * Placement: a plain server-rendered block that follows the existing
 * journey (`YulaExperience`, 3D or its StaticExperience twin). It does not
 * touch the journey, the persistent scene host, `html[data-scene="live"]`,
 * Lenis or PageTransition. It paints an opaque page ground at z-index 1, so
 * the journey's fixed overlay and the WebGL layer sit behind it once the
 * visitor scrolls past the journey. Because it is server HTML, the same
 * seven headings exist with no JavaScript, no WebGL and reduced motion.
 *
 * Each scene states one message; the bodies are filled by WEB-P0-03b..03h.
 *
 * `firstView` (YL-041d, flag-off page only): scene 1 follows the page title at once, so on a phone (360-479 px)
 * its spacing and text are tighter and the first link ends inside a 390x844 screen.
 */
export async function HomeScenes({ locale, now = new Date(), firstView = false }: { locale: Locale; now?: Date; firstView?: boolean }) {
  const t = await getTranslations({ locale, namespace: "home" });

  // All fourteen catalogues are translated, so the block inherits the page's
  // lang/dir; no language override is needed (WCAG 3.1.2).
  const ts = await getTranslations({ locale, namespace: "status" });
  // `/studio` exists only while the server flag is on (it answers 404 otherwise).
  const studioOpen = studioEnabled();

  return (
    <div
      data-home-scenes="true"
      className="home-closing-ground relative z-[1] bg-[rgb(var(--yula-page-rgb))] text-ink-50 border-t border-white/10"
    >
      <nav
        aria-label={t("navLabel")}
        className={`max-w-7xl mx-auto px-6 lg:px-10 pt-10 ${firstView ? "min-[360px]:max-[480px]:pt-4" : ""}`}
      >
        <ol className="flex flex-wrap gap-x-2 gap-y-1 font-mono text-[11px] tracking-widest uppercase text-ink-300">
          {HOME_SCENES.map((scene) => (
            <li key={scene.id}>
              <a
                href={`#${scene.id}`}
                data-home-scene-link={scene.n}
                className="focusable inline-flex min-h-[44px] items-center gap-2 px-2 hover:text-ink-50 transition-colors"
              >
                <span aria-hidden="true">{String(scene.n).padStart(2, "0")}</span>
                {t(`${scene.key}.label`)}
              </a>
            </li>
          ))}
        </ol>
      </nav>

      {HOME_SCENES.map((scene) => {
        const headingId = `${scene.id}-title`;
        const tight = firstView && scene.n === 1;
        return (
          <section
            key={scene.id}
            id={scene.id}
            data-home-scene={scene.n}
            aria-labelledby={headingId}
            className={`max-w-7xl mx-auto px-6 lg:px-10 py-20 md:py-28 border-b border-white/[0.06] last:border-b-0 ${tight ? "min-[360px]:max-[480px]:pt-8" : ""}`}
          >
            <p
              aria-hidden="true"
              className="font-mono text-[11px] tracking-widest uppercase text-ink-300"
            >
              {String(scene.n).padStart(2, "0")} / {String(HOME_SCENES.length).padStart(2, "0")}
            </p>
            <h2
              id={headingId}
              className={`mt-4 max-w-[26ch] font-display text-3xl md:text-5xl font-semibold leading-[1.1] tracking-tight ${tight ? "min-[360px]:max-[480px]:mt-3 min-[360px]:max-[480px]:text-[26px] min-[360px]:max-[480px]:leading-[1.1]" : ""}`}
            >
              {t(`${scene.key}.title`)}
            </h2>
            <p className={`mt-6 max-w-[62ch] text-base md:text-lg leading-relaxed text-ink-200 ${tight ? "min-[360px]:max-[480px]:mt-3.5 min-[360px]:max-[480px]:text-[15px] min-[360px]:max-[480px]:leading-normal" : ""}`}>
              {t(`${scene.key}.message`)}
            </p>
            {scene.n === 1 ? <Scene1Identity t={t} ts={ts} /> : null}
            {scene.n === 2 ? <Scene2Difference t={t} ts={ts} /> : null}
            {scene.n === 3 ? <Scene3Products t={t} locale={locale} now={now} /> : null}
            {scene.n === 6 ? <Scene6Trust t={t} ts={ts} locale={locale} /> : null}
            {scene.n === 4 ? (
              <Scene4Engineering
                t={t}
                ts={ts}
                lang={locale === "tr" ? "tr" : "en"}
                locale={locale}
                studioOpen={studioOpen}
              />
            ) : null}
            {scene.n === 7 ? <Scene7Start t={t} locale={locale} /> : null}
            {scene.n === 5 ? <Scene5Lab t={t} locale={locale} /> : null}
          </section>
        );
      })}
    </div>
  );
}
