import { renderOgCard } from "../og-card";
import { ogImageParams, ogLocaleFromParam } from "../paths";

export const runtime = "nodejs";
export const dynamic = "force-static";
export const dynamicParams = false;

export function generateStaticParams() {
  return ogImageParams();
}

/** Umbrella social card in one interface language: /opengraph-image/<locale>.png. */
export async function GET(_request: Request, { params }: { params: Promise<{ locale: string }> }) {
  const locale = ogLocaleFromParam((await params).locale);
  if (!locale) return new Response(null, { status: 404 });
  return renderOgCard(locale);
}
