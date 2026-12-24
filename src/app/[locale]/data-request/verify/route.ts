import { randomBytes } from "node:crypto";
import { isLocale } from "@/i18n/locales";
import { verificationPage } from "@/lib/private-pages/verify";
import { privatePageHeaders } from "@/lib/private-pages/headers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// On Cloudflare this page is a ready file (YL-092, scripts/cloudflare-private-pages.mjs); this route answers everywhere
// else, and there for every request the file is not meant for.
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ locale: string }> },
): Promise<Response> {
  const { locale } = await params;
  // Route handlers do not inherit the layout's locale guard. In particular,
  // dotted locale aliases skip middleware and must not render this document
  // under the general config CSP.
  if (!isLocale(locale)) {
    return new Response(null, { status: 404 });
  }
  const nonce = randomBytes(18).toString("base64");
  const key = `'nonce-${nonce}'`;
  const { html, connect } = verificationPage(locale, ` nonce="${nonce}"`);
  return new Response(html, { status: 200, headers: privatePageHeaders({ script: key, style: key, connect }) });
}
