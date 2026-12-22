/**
 * YL-079: which event may be counted on which page. docs/operations/visit-count.md.
 *
 * The browser asks before it sends and the server asks again before it stores. A page or an event that is not here is
 * not counted, so a new page starts uncounted. Left out on purpose: data request, verification, parental consent,
 * account deletion, privacy, terms and support.
 */
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import type { EventName } from "./events";

/** The products of the public registry; a test compares the two. Written out, because the registry's texts must not get into the browser bundle. */
export const COUNTED_PRODUCTS = ["braavolabs", "choreia", "gravita", "jablab", "lifeos", "lissom", "ostinato"] as const;
const PRODUCT = COUNTED_PRODUCTS.join("|");

const PAGES = {
  home: "",
  products: "/projects",
  product: `/projects/(?:${PRODUCT})`,
  contact: "/contact",
  consulting: "/consulting",
  studio: "/studio",
  /** links.yulalab.com names its own pages like this. */
  hub: "/links",
  hubProduct: `/links/(?:${PRODUCT})`,
};
export type CountedPage = keyof typeof PAGES;

/**
 * Only events that a page really sends. The other names of EVENT_NAMES are known to the database but nobody sends
 * them, so they are refused; whoever starts to send one adds it here.
 */
export const COUNTED_ON: Readonly<Partial<Record<EventName, readonly CountedPage[]>>> = {
  home_view: ["home"],
  home_primary_cta: ["home"],
  product_view: ["product", "hubProduct"],
  product_primary_cta: ["home", "products", "product", "hub", "hubProduct"],
  store_outbound: ["products", "product", "hub", "hubProduct"],
  studio_view: ["studio"],
  studio_application_started: ["studio"],
  studio_application_submitted: ["studio"],
  lead_form_started: ["contact", "consulting"],
  lead_form_submitted: ["contact", "consulting"],
};

const PREFIX = new RegExp(`^/(?:${SUPPORTED_LOCALES.join("|")})(?=/|$)`);
const RULES = (Object.keys(PAGES) as CountedPage[]).map((kind) => [kind, new RegExp(`^${PAGES[kind]}/?$`)] as const);

/** Undefined: this page is never counted. */
export function countedPage(path: string): CountedPage | undefined {
  const rest = path.replace(PREFIX, "");
  return RULES.find(([, rule]) => rule.test(rest))?.[0];
}

export function isCounted(event: EventName, path: string): boolean {
  const page = countedPage(path);
  return page !== undefined && (COUNTED_ON[event]?.includes(page) ?? false);
}
