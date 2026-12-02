import { FEED_LOCALES, buildFeed, feedResponse, isFeedLocale } from "../feed";

export const runtime = "nodejs";
export const dynamic = "force-static";
export const dynamicParams = false;

/** The dot keeps /rss/<locale>.xml out of the locale middleware matcher. */
export function generateStaticParams() {
  return FEED_LOCALES.filter((locale) => locale !== "tr").map((locale) => ({ locale: `${locale}.xml` }));
}

export async function GET(_request: Request, { params }: { params: Promise<{ locale: string }> }) {
  const raw = (await params).locale;
  const locale = raw.endsWith(".xml") ? raw.slice(0, -".xml".length) : "";
  if (!isFeedLocale(locale) || locale === "tr") return new Response(null, { status: 404 });
  return feedResponse(await buildFeed(locale));
}
