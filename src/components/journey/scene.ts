/** YL-106: what a browser may say about its connection and its device; Safari and Firefox leave most of it out. */
type Told = Navigator & {
  connection?: { saveData?: boolean; effectiveType?: string };
  deviceMemory?: number;
};

export const LESS_MOTION = "(prefers-reduced-motion: reduce)";
const REFUSED = [LESS_MOTION, "(prefers-reduced-data: reduce)", "(forced-colors: active)"];

/**
 * May the scroll scene be fetched at all? Not with less movement, data saving or own colours, not on a slow connection
 * and not on a weak device (under 4 GB of memory or under 4 cores). What a browser does not tell counts as no objection.
 */
export function sceneAllowed(win: Window = window): boolean {
  if (REFUSED.some((query) => win.matchMedia(query).matches)) return false;
  const { connection, deviceMemory = 4, hardwareConcurrency = 4 } = win.navigator as Told;
  if (connection?.saveData || /2g|3g/.test(connection?.effectiveType ?? "")) return false;
  return deviceMemory >= 4 && hardwareConcurrency >= 4;
}
