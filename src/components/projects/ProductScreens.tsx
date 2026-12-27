import { useTranslations } from "next-intl";
import { ScreensBeforeDemo } from "@/components/projects/ScreensBeforeDemo";
/* eslint-disable @next/next/no-img-element -- intrinsic width/height reserve the box; lazy + async decode. */
import { inReleasedVersion, SCREEN_SIZE, SCREEN_SLOTS, SCREEN_TWIN_WIDTHS, screenPath } from "@/data/product-screens";
import { previewWebpSrcSet } from "@/lib/preview-webp";

/** Slots of a product whose picture has a complete record and the mark "in the released version"; nothing else is ever drawn. */
export function readyScreens(slug: string) {
  return SCREEN_SLOTS.filter((slot) => slot.slug === slug && inReleasedVersion(screenPath(slot)));
}

/**
 * Real screens from the iPhone simulator with made-up data (YL-024). Draws nothing until a slot has its
 * file, its record and its mark.
 *
 * `beforeDemo`: on a page whose demo promises to send nothing, the pictures may not wait for the scroll that
 * brings the demo into view. The server still sends them as lazy, so they do not compete with the first view;
 * `ScreensBeforeDemo` asks for them when the page wakes up, before the demo can be used.
 */
export function ProductScreens({ slug, beforeDemo = false }: { slug: string; beforeDemo?: boolean }) {
  const t = useTranslations("productScreens");
  const ready = readyScreens(slug);
  if (ready.length === 0) return null;
  return (
    <section className="mb-12" data-product-screens={slug}>
      <p className="mb-6 max-w-2xl text-sm leading-[1.7] text-ink-300">{t("caption")}</p>
      <ul role="list" className="m-0 grid list-none grid-cols-2 gap-4 p-0 sm:grid-cols-3">
        {ready.map((slot) => {
          const src = screenPath(slot);
          return (
            <li key={src}>
              <picture className="block">
                <source type="image/webp" srcSet={previewWebpSrcSet(src, SCREEN_TWIN_WIDTHS)} sizes="(min-width: 640px) 33vw, 50vw" />
                <img
                  src={src}
                  alt={t(slot.altKey)}
                  width={SCREEN_SIZE.width}
                  height={SCREEN_SIZE.height}
                  loading="lazy"
                  fetchPriority={beforeDemo ? "low" : undefined}
                  decoding="async"
                  className="block h-auto w-full rounded-lg"
                  style={{ aspectRatio: `${SCREEN_SIZE.width} / ${SCREEN_SIZE.height}` }}
                />
              </picture>
            </li>
          );
        })}
      </ul>
      {beforeDemo ? <ScreensBeforeDemo /> : null}
    </section>
  );
}
