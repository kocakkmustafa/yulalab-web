import { renderOgCard } from "./og-card";

export const runtime = "nodejs";
export const dynamic = "force-static";

/**
 * Default OpenGraph image for the umbrella landing page (Turkish, the lab's
 * default voice). Lives at the top of the app tree (not inside [locale]) so
 * the Next.js metadata router doesn't fight the next-intl `as-needed`
 * rewrite. Other languages: /opengraph-image/<locale>.png.
 */
export function GET() {
  return renderOgCard("tr");
}
