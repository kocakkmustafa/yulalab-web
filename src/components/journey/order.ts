import { sortByProductOrder } from "@/lib/product-index";
import { STATUS_PILL_KEY } from "@/lib/status-pill-key";
import type { ProjectStatus } from "@/lib/types";

export type JourneyState = (typeof STATUS_PILL_KEY)[ProjectStatus];

/** What can be used stands first, what cannot stands last. */
export const STATES: readonly JourneyState[] = ["live", "beta", "research", "comingSoon"];

/**
 * The products by the state in the product record; inside one state in the one order of the site (PRODUCT_ORDER).
 * No list by hand: a product moves when its record changes. A state without a product is left out.
 */
export function workingFirst<T extends { slug: string; status: ProjectStatus }>(products: readonly T[]): { state: JourneyState; items: T[] }[] {
  const sorted = sortByProductOrder(products);
  return STATES.map((state) => ({ state, items: sorted.filter(({ status }) => STATUS_PILL_KEY[status] === state) })).filter(({ items }) => items.length > 0);
}
