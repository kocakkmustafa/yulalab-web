import { articleNotes } from "@/data/notes";
import { localePath } from "@/i18n/locales";
import { siteOrigin } from "@/lib/site-origin";

/**
 * The notes are written in Turkish and English only, so only those two
 * feeds exist. Other languages would repeat the English text under a
 * different address.
 */
export const FEED_LOCALES = ["tr", "en"] as const;
export type FeedLocale = (typeof FEED_LOCALES)[number];

export function isFeedLocale(value: string): value is FeedLocale {
  return FEED_LOCALES.some((locale) => locale === value);
}

/** The feed addresses are published and stay: Turkish at the root address; English lives beside the other per-language files. */
export function feedPath(locale: FeedLocale): string {
  return locale === "tr" ? "/rss.xml" : "/rss/en.xml";
}

function notesPath(locale: FeedLocale, slug?: string): string {
  return localePath(locale, `/notes${slug ? `/${slug}` : ""}`);
}

/** The name a feed reader knows a note by. It never changes, or every note would come up as new: these are the addresses of the first version. */
function noteId(locale: FeedLocale, slug: string): string {
  return `${locale === "tr" ? "" : "/en"}/notes/${slug}`;
}

/** XML 1.0 text: escape markup characters and drop code points the format forbids. */
export function xmlEscape(value: string): string {
  return value
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** RFC 822 date for a YYYY-MM-DD note date, fixed at 12:00 UTC so it never slips a day. */
export function rfc822(date: string): string {
  return new Date(`${date}T12:00:00Z`).toUTCString();
}

export async function buildFeed(locale: FeedLocale): Promise<string> {
  const origin = siteOrigin();
  const messages = (await import(`../../../messages/${locale}.json`)).default as {
    notes: { title: string; intro: string };
  };
  const items = articleNotes.map((note) => {
    const link = `${origin}${notesPath(locale, note.slug)}`;
    return [
      "    <item>",
      `      <title>${xmlEscape(note.title[locale])}</title>`,
      `      <link>${xmlEscape(link)}</link>`,
      `      <guid isPermaLink="false">${xmlEscape(origin + noteId(locale, note.slug))}</guid>`,
      `      <pubDate>${rfc822(note.date)}</pubDate>`,
      `      <description>${xmlEscape(note.body[locale])}</description>`,
      "    </item>",
    ].join("\n");
  });
  const newest = articleNotes.map((note) => note.date).sort().at(-1);
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
    "  <channel>",
    `    <title>${xmlEscape(`Yula Lab — ${messages.notes.title}`)}</title>`,
    `    <link>${xmlEscape(`${origin}${notesPath(locale)}`)}</link>`,
    `    <description>${xmlEscape(messages.notes.intro)}</description>`,
    `    <language>${locale}</language>`,
    ...(newest ? [`    <lastBuildDate>${rfc822(newest)}</lastBuildDate>`] : []),
    `    <atom:link href="${xmlEscape(`${origin}${feedPath(locale)}`)}" rel="self" type="application/rss+xml"/>`,
    ...items,
    "  </channel>",
    "</rss>",
    "",
  ].join("\n");
}

export function feedResponse(body: string): Response {
  return new Response(body, {
    headers: {
      "content-type": "application/rss+xml; charset=utf-8",
      "cache-control": "public, max-age=0, s-maxage=3600, stale-while-revalidate=86400",
    },
  });
}
