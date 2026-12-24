/**
 * A plain anchor to a section (the skip link, a heading's own link) makes a history entry the router did not write, and
 * the router ignores Back to such an entry: the address changes, the page stays (YL-085, Next 16.5). Written once more
 * through history.replaceState, which Next follows, the entry carries the page that is open. The browser's own jump and
 * its focus are not touched.
 */
export function startAnchorEntries(): () => void {
  const adopt = (event: HashChangeEvent) => {
    if (window.history.state?.__NA) return;
    // Only an anchor on the page that is open: an entry of another page must not get this one.
    if (new URL(event.oldURL).pathname !== window.location.pathname) return;
    window.history.replaceState(window.history.state, "", window.location.href);
  };
  window.addEventListener("hashchange", adopt);
  return () => window.removeEventListener("hashchange", adopt);
}
