import { OPT_OUT_COOKIE, hasOptedOut } from "@/lib/analytics/refusal";
import { readBounded } from "@/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The longest time a browser keeps a cookie. Every later visit to this address starts it again. */
const KEEP_SECONDS = 400 * 24 * 60 * 60;

/**
 * YL-079: takes this browser out of the visit count, and back in. For the founder and staff, on each device once;
 * a visitor may use it too. Works without JavaScript. docs/operations/visit-count.md.
 *
 * The answer to the button is a redirect, so the page always says what the browser really sent back, not what we hoped
 * it would keep.
 */
const HEADERS = { "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow" };

/** On our own domain the cookie also reaches us from links.yulalab.com. Anywhere else it belongs to that host alone. */
function cookie(host: string, keep: boolean): string {
  const ours = /^(?:www\.)?yulalab\.com$/i.test(host) ? "; Domain=yulalab.com; Secure" : "";
  return `${OPT_OUT_COOKIE}=${keep ? "1" : ""}; Path=/; Max-Age=${keep ? KEEP_SECONDS : 0}; SameSite=Lax${ours}`;
}

const page = (out: boolean) => `<!doctype html>
<html lang="tr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Yula Lab · ${out ? "Sayılmıyor" : "Sayılabilir"}</title>
</head>
<body>
<main>
<h1>${out ? "Bu tarayıcı ziyaret sayımına girmiyor." : "Bu tarayıcı ziyaret sayımına girebilir."}</h1>
<p>Seçim yalnız bu tarayıcı için geçerli. Çerezleri silersen ya da 400 gün boyunca bu sayfayı açmazsan yeniden seçmen gerekir.</p>
<p lang="en">${out ? "This browser is left out of the visit count." : "This browser may be counted."} The choice holds for this browser only, until its cookies are deleted or this page has not been opened for 400 days.</p>
<form method="post"><button name="counted" value="${out ? "yes" : "no"}">${out ? "Yeniden say · Count again" : "Sayma · Leave out"}</button></form>
</main>
</body>
</html>
`;

const host = (request: Request) => (request.headers.get("host") ?? new URL(request.url).host).replace(/:\d+$/, "");

export async function GET(request: Request): Promise<Response> {
  const out = hasOptedOut(request.headers.get("cookie"));
  const headers = new Headers({ ...HEADERS, "Content-Type": "text/html; charset=utf-8" });
  if (out) headers.set("Set-Cookie", cookie(host(request), true));
  return new Response(page(out), { headers });
}

export async function POST(request: Request): Promise<Response> {
  // Another site must not be able to switch the choice. Browsers without Sec-Fetch-Site send Origin with a form.
  const site = request.headers.get("sec-fetch-site");
  const own = site === null ? (request.headers.get("origin") ?? "").replace(/^https?:\/\//, "") === request.headers.get("host") : site === "same-origin";
  if (!own) return new Response(null, { status: 403, headers: HEADERS });
  const body = await readBounded(request, 64);
  const counted = body.ok ? new URLSearchParams(body.text).get("counted") : null;
  if (counted !== "yes" && counted !== "no") return new Response(null, { status: 400, headers: HEADERS });
  return new Response(null, {
    status: 303,
    headers: { ...HEADERS, Location: "/api/events/opt-out", "Set-Cookie": cookie(host(request), counted === "no") },
  });
}
