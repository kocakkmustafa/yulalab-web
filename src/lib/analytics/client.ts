import { isLocale } from "@/i18n/locales";
import { browserAllows } from "@/lib/measurement-choice";
import { storedTag } from "./campaign-tags";
import { categoryForHost } from "./host-category";
import { isCounted } from "./pages";
import type { EventName, EventLocale, TargetCategory } from "./events";

/**
 * Browser-side half of the attribution chain.
 *
 * Design constraint that shapes everything here: an outbound click is a
 * navigation. The page is about to be torn down, so the event must be
 * handed to the browser in a way that survives unload (sendBeacon), and
 * nothing may ever delay or cancel the navigation itself. A funnel that
 * costs the visitor a click is worse than no funnel.
 */

/** Tab-scoped. A browser may copy it into a duplicated tab or bring it back with a restored one. */
export const SESSION_STORAGE_KEY = "yula.session";
export const UTM_STORAGE_KEY = "yula.utm";

export type Utm = {
  source?: string;
  medium?: string;
  campaign?: string;
  content?: string;
};

/** Mirrors the server's UTM rule, so we never send a payload we know is invalid. */
const UTM_PATTERN = /^[A-Za-z0-9_\-.]{1,64}$/;

export function newSessionToken(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function extractUtm(params: URLSearchParams): Utm {
  const utm: Utm = {};
  const map = [
    ["utm_source", "source"],
    ["utm_medium", "medium"],
    ["utm_campaign", "campaign"],
    ["utm_content", "content"],
  ] as const;
  for (const [param, key] of map) {
    const value = params.get(param);
    // A value the server would reject is dropped here rather than sent.
    // Otherwise one malformed inbound link would 400 every event on the
    // landing page, and the funnel would look broken instead of the link.
    // A value we do not know becomes "other" here, so the event never carries it.
    if (value && UTM_PATTERN.test(value)) utm[key] = storedTag(key, value);
  }
  return utm;
}

export type BuildEventInput = {
  event: EventName;
  locale: EventLocale;
  page: string;
  product?: string;
  target?: string;
  targetCategory?: TargetCategory;
  session: string;
  utm: Utm;
};

/** Strips query/fragment: the server rejects them, and they are where PII leaks. */
function pathOnly(page: string): string {
  return page.split("#")[0].split("?")[0] || "/";
}

export function buildEventBody(input: BuildEventInput): Record<string, unknown> {
  const body: Record<string, unknown> = {
    v: 1,
    event: input.event,
    locale: input.locale,
    page: pathOnly(input.page),
    session: input.session,
  };
  // Keys are added only when present — an explicit `undefined` would
  // survive JSON.stringify as a missing key anyway, but building the object
  // this way keeps "what we send" readable in a network trace.
  if (input.product) body.product = input.product;
  if (input.target) body.target = input.target;
  if (input.targetCategory) body.targetCategory = input.targetCategory;
  for (const key of ["source", "medium", "campaign", "content"] as const) {
    const value = input.utm[key];
    if (value) body[key] = value;
  }
  return body;
}

/** One value per page load when the tab keeps nothing: its events still belong to one visit. */
let unstoredToken: string | undefined;

function readSession(): string {
  try {
    const existing = window.sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (existing && /^[a-f0-9]{32}$/.test(existing)) return existing;
    const token = newSessionToken();
    window.sessionStorage.setItem(SESSION_STORAGE_KEY, token);
    return token;
  } catch {
    // Private mode / storage blocked: grouped until the next page load only.
    return (unstoredToken ??= newSessionToken());
  }
}

/**
 * Captures UTM on arrival and keeps it for the rest of the tab, so a visitor
 * who lands from links.yulalab.com, browses two pages and then clicks
 * through to the App Store still carries the original campaign. Without
 * this, every outbound would look like direct traffic.
 */
export function rememberUtm(): Utm {
  try {
    const fromUrl = extractUtm(new URLSearchParams(window.location.search));
    if (Object.keys(fromUrl).length > 0) {
      window.sessionStorage.setItem(UTM_STORAGE_KEY, JSON.stringify(fromUrl));
      return fromUrl;
    }
    const stored = window.sessionStorage.getItem(UTM_STORAGE_KEY);
    return stored ? (JSON.parse(stored) as Utm) : {};
  } catch {
    return {};
  }
}

/** Without a yes, or after it was taken back, the tab keeps nothing of the visit. */
export function forgetVisit(): void {
  unstoredToken = undefined;
  try {
    window.sessionStorage.removeItem(SESSION_STORAGE_KEY);
    window.sessionStorage.removeItem(UTM_STORAGE_KEY);
  } catch {
    /* storage blocked: there is nothing to remove */
  }
}

export type TrackInput = Omit<BuildEventInput, "session" | "utm" | "page" | "locale"> & {
  locale?: EventLocale;
  page?: string;
};

/**
 * Fire-and-forget. Never throws, never awaits: the caller is usually
 * mid-navigation. Returns false when nothing was sent, so that a view can be
 * counted after a yes on the same page. Without the visitor's yes it reads
 * nothing but that choice.
 *
 * sendBeacon is preferred because the browser guarantees delivery attempts
 * after the document is gone. Every browser we support has it, so where it is
 * missing or says no, somebody switched it off: the event is lost and no other
 * way is tried (YL-079).
 */
export function attributionEnabled(): boolean {
  return process.env.NEXT_PUBLIC_ATTRIBUTION_ENABLED === "1";
}

export function track(input: TrackInput): boolean {
  if (typeof window === "undefined") return false;
  // Off by default: one environment variable turns the whole chain on, after
  // the steps in docs/operations/visit-count.md.
  if (!attributionEnabled()) return false;
  try {
    // First of all, before the page looks at anything else.
    if (!browserAllows("visits")) {
      forgetVisit();
      return false;
    }
    // A page the browser opened in advance is no visit yet, and may never become one.
    if ((document as Document & { prerendering?: boolean }).prerendering) {
      document.addEventListener("prerenderingchange", () => track(input), { once: true });
      return true;
    }
    // A test or a robot that says so itself. Others cannot be told apart (visit-count.md, "Limits").
    if (navigator.webdriver) return false;
    const page = input.page ?? window.location.pathname;
    if (!isCounted(input.event, page)) return false;
    const segment = window.location.pathname.split("/")[1];
    const pageLocale = isLocale(segment) ? segment : "tr";
    const locale: EventLocale = input.locale ?? pageLocale;
    const body = buildEventBody({
      ...input,
      locale,
      page,
      session: readSession(),
      utm: rememberUtm(),
    });
    const json = JSON.stringify(body);
    return navigator.sendBeacon?.("/api/events", new Blob([json], { type: "application/json" })) ?? false;
  } catch {
    /* Same reasoning: a broken funnel must not break the page. */
    return false;
  }
}


/**
 * Client-side view of the target category, using the SAME function the
 * server decides with. It was briefly a second implementation of the same
 * rule living in TrackedLink — the exact duplication that let the
 * hand-written `targetCategory="web"` drift away from an App Store
 * destination in the first place. The value is only a hint: the server
 * re-derives it and its answer wins.
 */
export function categoriseTarget(href: string): TargetCategory {
  try {
    return categoryForHost(new URL(href).host);
  } catch {
    return "web";
  }
}
