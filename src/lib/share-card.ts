import type { Metadata } from "next";
import { ogImagePath } from "@/app/opengraph-image/paths";
import { company } from "@/data/company";
import { OG_LOCALES } from "@/i18n/locales";

interface Card {
  title: string;
  description: string;
  /** Path of a 1200 × 630 picture; without it the one of the page's language. */
  image?: string;
}

/**
 * Metadata of a page together with what a shared link to it shows (`og:*`, `twitter:*`). The card says the page's own
 * title and description unless `card` gives others. It is always written out whole: Next replaces the `openGraph` and
 * `twitter` of the layout with those of the page, it does not merge them, so a field left out here is gone.
 */
export function withShareCard<M extends Metadata & { title: string; description: string }>(locale: string, metadata: M, card: Card = metadata): M & Pick<Metadata, "openGraph" | "twitter"> {
  const { title, description, image = ogImagePath(locale) } = card;
  return {
    ...metadata,
    openGraph: {
      type: "website",
      locale: OG_LOCALES[locale as keyof typeof OG_LOCALES],
      siteName: company.name,
      title,
      description,
      images: [{ url: image, width: 1200, height: 630 }],
    },
    twitter: { card: "summary_large_image", title, description, images: [image] },
  };
}
