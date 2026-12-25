import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";

// YL-091: the not-found page of each language, made once while building. It answers 404, as this address did before.
// On Cloudflare the Worker sends its HTML for every address that belongs to no page (scripts/cloudflare-unknown-address.mjs);
// `[...rest]` renders the same page for each request and stays the way for everything else.
export { generateMetadata } from "../[...rest]/page";

export default async function PageNotFound({ params }: { params: Promise<{ locale: string }> }) {
  setRequestLocale((await params).locale);
  notFound();
}
