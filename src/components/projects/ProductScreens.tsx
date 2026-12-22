import { useTranslations } from "next-intl";
/* eslint-disable @next/next/no-img-element -- intrinsic width/height reserve the box; lazy + async decode. */
import { SCREEN_RECORDS, SCREEN_SIZE, SCREEN_SLOTS, SCREEN_TWIN_WIDTHS, screenPath } from "@/data/product-screens";
import { previewWebpSrcSet } from "@/lib/preview-webp";

/** Slots of a product whose picture has a complete record; nothing else is ever drawn. */
export function readyScreens(slug: string) {
  return SCREEN_SLOTS.filter((slot) => slot.slug === slug && SCREEN_RECORDS[screenPath(slot)] !== undefined);
}

/**
 * Real screens from the iPhone simulator with made-up data (YL-024). Draws nothing until a slot has its
 * file and its record, so adding the files is the only step left.
 */
export function ProductScreens({ slug }: { slug: string }) {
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
                  decoding="async"
                  className="block h-auto w-full rounded-lg"
                  style={{ aspectRatio: `${SCREEN_SIZE.width} / ${SCREEN_SIZE.height}` }}
                />
              </picture>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
