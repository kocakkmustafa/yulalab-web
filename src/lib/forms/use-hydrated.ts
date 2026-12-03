import { useSyncExternalStore } from "react";

const subscribe = () => () => {};

/**
 * False in the server HTML and during the hydration pass, true once React owns
 * the page. The forms keep their submit button disabled until then: without
 * JavaScript (or before hydration) a submit would be the browser's own, a GET
 * that writes the name, email and message into the address bar, history, server
 * log and Referer. A disabled default button also blocks implicit submission
 * (Enter in a field).
 */
export function useHydrated(): boolean {
  return useSyncExternalStore(subscribe, () => true, () => false);
}
