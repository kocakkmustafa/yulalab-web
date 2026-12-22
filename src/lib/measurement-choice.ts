/**
 * YL-079, YL-103: the visitor's choice about the visit count and the speed measurement. docs/operations/visit-count.md.
 *
 * Nothing is counted or measured without a stored yes for exactly that purpose, and a browser that asks not to be tracked
 * (Global Privacy Control, Do Not Track) means no, whatever is stored. Asked in the browser before anything is read,
 * kept or sent, and again on the server before anything is stored. Each purpose has its own answer and its own cookie;
 * the cookies are the same for everybody who chose the same and name nobody.
 */
export const PURPOSES = ["visits", "speed"] as const;
export type Purpose = (typeof PURPOSES)[number];
export type Answer = "yes" | "no";

export const CHOICE_COOKIES: Readonly<Record<Purpose, string>> = { visits: "yula_count_visits", speed: "yula_count_speed" };

/** The address that stores a choice, and shows it without JavaScript. */
export const CHOICE_PATH = "/api/events/opt-out";

/** 12 months from the choice. Nothing prolongs it; afterwards the question is open again. */
export const CHOICE_SECONDS = 365 * 24 * 60 * 60;

/** Sent to the window when a choice was stored or taken back, in this tab or in another one. */
export const CHOICE_EVENT = "yula:choice";

/** What is switched on, so what there is to ask about. Empty: no question, no link, no trace of either on any page. */
export function activePurposes(): Purpose[] {
  const on: Record<Purpose, boolean> = {
    visits: process.env.NEXT_PUBLIC_ATTRIBUTION_ENABLED === "1",
    speed: process.env.NEXT_PUBLIC_FIELD_SPEED_ENABLED === "1",
  };
  return PURPOSES.filter((purpose) => on[purpose]);
}

/** Undefined: not answered. Two cookies of one name that disagree mean no. */
export function storedAnswer(cookies: string | null | undefined, purpose: Purpose): Answer | undefined {
  const start = `${CHOICE_COOKIES[purpose]}=`;
  const values = (cookies ?? "").split(";").map((part) => part.trim())
    .filter((part) => part.startsWith(start)).map((part) => part.slice(start.length));
  if (values.includes("no")) return "no";
  return values.includes("yes") ? "yes" : undefined;
}

export function browserSignalsNo(): boolean {
  const nav = navigator as Navigator & { globalPrivacyControl?: unknown };
  const old = window as Window & { doNotTrack?: unknown };
  return Boolean(nav.globalPrivacyControl) || /^(?:1|yes)$/.test(String(nav.doNotTrack || old.doNotTrack || ""));
}

export function browserAllows(purpose: Purpose): boolean {
  return !browserSignalsNo() && storedAnswer(document.cookie, purpose) === "yes";
}

export function requestSignalsNo(headers: Headers): boolean {
  return headers.get("sec-gpc") === "1" || headers.get("dnt") === "1";
}

export function requestAllows(headers: Headers, purpose: Purpose): boolean {
  return !requestSignalsNo(headers) && storedAnswer(headers.get("cookie"), purpose) === "yes";
}

/** Undefined takes the answer back. On our own domain the cookie also reaches links.yulalab.com, elsewhere only that host. */
export function choiceCookie(purpose: Purpose, answer: Answer | undefined, host: string): string {
  const ours = /^(?:www\.)?yulalab\.com$/i.test(host) ? "; Domain=yulalab.com; Secure" : "";
  return `${CHOICE_COOKIES[purpose]}=${answer ?? ""}; Path=/; Max-Age=${answer ? CHOICE_SECONDS : 0}; SameSite=Lax${ours}`;
}
