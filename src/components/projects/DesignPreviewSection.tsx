import { localized, text } from "@/lib/localized";
/* eslint-disable @next/next/no-img-element -- intrinsic width/height reserve the box; lazy + async decode. */
import { designPreviews } from "@/data/product-presentations";
import { IMAGE_DIMENSIONS } from "@/data/image-dimensions";
import { DESIGN_PREVIEW_SIZES, DESIGN_PREVIEW_WIDTHS, previewWebpSrcSet } from "@/lib/preview-webp";
import type { Locale } from "@/lib/types";

/** English design previews. Never a screenshot of a built app; the copy says so. */
export function DesignPreviewSection({ slug, locale }: { slug: string; locale: Locale }) {
  const previews = designPreviews[slug];
  if (!previews?.length) return null;
  const portrait = slug === "lifeos";
  // WEB-016: the PNG stays the evidence and the `<img src>` fallback; static WebP twins (two downscales and one at the PNG's own width) are offered first.
  const twinWidths = DESIGN_PREVIEW_WIDTHS[slug];

  return (
    <section className="mb-12" data-design-previews={slug} aria-labelledby={`design-previews-${slug}`}>
      <p id={`design-previews-${slug}`} className="font-mono text-xs uppercase tracking-widest text-ink-400">
        {text(locale, "Tasarım önizlemesi", "Design preview")}
      </p>
      <p className="mt-3 mb-6 max-w-2xl text-sm leading-[1.7] text-ink-300">
        {text(
          locale,
          "Bu görseller uygulama arayüzünün İngilizce tasarım önizlemeleridir. Yayımlanmış bir sürümün ekran görüntüsü, satışa hazır olma ya da sonuç kanıtı değildir.",
          "These images are English design previews of the app interface. They are not a capture of a published version, and not evidence of sales readiness or results.",
        )}
        {slug === "braavolabs" ? ` ${text(locale, "İçlerindeki bütün adlar, tutarlar, sayılar ve saatler uydurmadır.", "All names, amounts, numbers and times in them are made up.")}` : null}
      </p>
      <ul role="list" className={`-mx-6 m-0 grid list-none gap-4 p-0 sm:mx-0 ${portrait ? "grid-cols-1 sm:grid-cols-2" : "grid-cols-1"}`}>
        {previews.map((preview) => {
          const size = IMAGE_DIMENSIONS[preview.path];
          return (
            <li key={preview.path}>
              <figure className="m-0 border-y border-white/10 bg-black/20 py-3 sm:rounded-xl sm:border sm:p-3">
                {/* The caption below says what the picture shows; the same words as alternative text would be read twice. */}
                <picture className="block">
                  {twinWidths ? (
                    <source type="image/webp" srcSet={previewWebpSrcSet(preview.path, twinWidths)} sizes={DESIGN_PREVIEW_SIZES[slug]} />
                  ) : null}
                  <img
                    src={preview.path}
                    alt=""
                    width={size?.width}
                    height={size?.height}
                    loading="lazy"
                    decoding="async"
                    className="block h-auto w-full sm:rounded-lg"
                    style={size ? { aspectRatio: `${size.width} / ${size.height}` } : undefined}
                  />
                </picture>
                <figcaption className="mt-3 px-6 text-[13px] leading-[1.6] text-ink-200 sm:px-0">{localized(preview.alt, locale)}</figcaption>
              </figure>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
