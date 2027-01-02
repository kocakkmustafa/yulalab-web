import { MEASUREMENT_TEXTS, type MeasurementTexts } from "@/data/measurement-choice-texts";
import { DEFAULT_LOCALE, isLocale, localePath, type Locale } from "@/i18n/locales";
import { CHOICE_PATH, PURPOSES, activePurposes, choiceCookies, requestSignalsNo, storedAnswer, type Purpose } from "@/lib/measurement-choice";
import { readBounded } from "@/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * YL-079: stores the visitor's choice about the visit count and the speed measurement, and shows it in 14 languages.
 * The question on the pages (MeasurementChoice.tsx) sends to POST; GET is the same choice without JavaScript.
 *
 * The server sets the cookies, because some browsers keep one that a script set for a few days only. The answer to a
 * button is a redirect, so the page always says what the browser really sent back. docs/operations/visit-count.md.
 */
const HEADERS = { "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow" };

const BUTTON = "min-height:44px;min-width:8em;margin-inline-end:12px;padding:8px 20px;font:inherit";

function choice(purpose: Purpose, t: MeasurementTexts, cookies: string | null, locale: Locale): string {
  const now = { yes: t.nowYes, no: t.nowNo, none: t.nowNone }[storedAnswer(cookies, purpose) ?? "none"];
  const button = (answer: "no" | "yes") =>
    `<button style="${BUTTON}" name="${purpose}" value="${answer}" aria-label="${t[purpose]}: ${t[answer]}">${t[answer]}</button>`;
  return `<h2>${t[purpose]}</h2>
<p>${t[`${purpose}Text`]}</p>
<p>${now}</p>
<form method="post"><input type="hidden" name="lang" value="${locale}">${button("no")}${button("yes")}</form>
`;
}

function page(locale: Locale, request: Request): string {
  const t = MEASUREMENT_TEXTS[locale];
  const purposes = activePurposes();
  const body = purposes.length === 0 ? `<p>${t.off}</p>`
    : requestSignalsNo(request.headers) ? `<p>${t.signal}</p>`
    : `<p>${t.intro}</p>\n${purposes.map((purpose) => choice(purpose, t, request.headers.get("cookie"), locale)).join("")}`;
  return `<!doctype html>
<html lang="${locale}" dir="${locale === "ar" ? "rtl" : "ltr"}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${t.settings} · Yula Lab</title>
</head>
<body style="max-width:42rem;margin:0 auto;padding:24px;font:17px/1.6 system-ui,sans-serif">
<main>
<h1>${t.settings}</h1>
${body}
</main>
<footer><p><a href="${localePath(locale)}">Yula Lab</a></p></footer>
</body>
</html>
`;
}

/** What the link asked for, else the language of the last visit. */
function language(wanted: string | null, request: Request): Locale {
  if (isLocale(wanted)) return wanted;
  const last = /(?:^|;\s*)NEXT_LOCALE=([^;]*)/.exec(request.headers.get("cookie") ?? "")?.[1];
  return isLocale(last) ? last : DEFAULT_LOCALE;
}

export async function GET(request: Request): Promise<Response> {
  const locale = language(new URL(request.url).searchParams.get("lang"), request);
  return new Response(page(locale, request), { headers: { ...HEADERS, "Content-Type": "text/html; charset=utf-8" } });
}

/** 303 stored · 400 no or another answer than yes and no, or a purpose that is switched off · 403 another site · 404 nothing to choose */
export async function POST(request: Request): Promise<Response> {
  const refuse = (status: number) => new Response(null, { status, headers: HEADERS });
  // Another site must not be able to switch the choice. Browsers without Sec-Fetch-Site send Origin with a form.
  const site = request.headers.get("sec-fetch-site");
  const own = site === null ? (request.headers.get("origin") ?? "").replace(/^https?:\/\//, "") === request.headers.get("host") : site === "same-origin";
  if (!own) return refuse(403);
  const active = activePurposes();
  if (active.length === 0) return refuse(404);
  const body = await readBounded(request, 128);
  if (!body.ok) return refuse(400);
  const form = new URLSearchParams(body.text);
  const asked = PURPOSES.filter((purpose) => form.has(purpose));
  if (asked.length === 0) return refuse(400);
  const host = (request.headers.get("host") ?? new URL(request.url).host).replace(/:\d+$/, "");
  const headers = new Headers({ ...HEADERS, Location: `${CHOICE_PATH}?lang=${language(form.get("lang"), request)}` });
  for (const purpose of asked) {
    const answer = form.get(purpose);
    if (!active.includes(purpose) || (answer !== "yes" && answer !== "no")) return refuse(400);
    for (const cookie of choiceCookies(purpose, answer, host)) headers.append("Set-Cookie", cookie);
  }
  return new Response(null, { status: 303, headers });
}
