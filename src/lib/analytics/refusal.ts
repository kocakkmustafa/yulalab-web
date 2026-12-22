/**
 * YL-079: who is not counted. Two ways, both checked in the browser (nothing is sent, nothing is kept in the tab) and
 * again on the server (nothing is stored), because links.yulalab.com sends with its own script:
 *  - the browser asks for it: Global Privacy Control or Do Not Track;
 *  - this browser was taken out at /api/events/opt-out. The cookie is the same for everybody and names nobody.
 */
export const OPT_OUT_COOKIE = "yula_uncounted";

const OPTED_OUT = new RegExp(`(?:^|;\\s*)${OPT_OUT_COOKIE}=1(?:;|$)`);

export function hasOptedOut(cookies: string | null | undefined): boolean {
  return OPTED_OUT.test(cookies ?? "");
}

export function browserRefuses(): boolean {
  const nav = navigator as Navigator & { globalPrivacyControl?: unknown };
  const old = window as Window & { doNotTrack?: unknown };
  if (nav.globalPrivacyControl) return true;
  if (/^(?:1|yes)$/.test(String(nav.doNotTrack || old.doNotTrack || ""))) return true;
  return hasOptedOut(document.cookie);
}

export function requestRefuses(headers: Headers): boolean {
  return headers.get("sec-gpc") === "1" || headers.get("dnt") === "1" || hasOptedOut(headers.get("cookie"));
}
