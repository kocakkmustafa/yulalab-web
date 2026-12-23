"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "@/i18n/navigation";
import { DURATION, EASE_UI } from "@/lib/motion";

const EXIT = `opacity ${DURATION.pageExit}s cubic-bezier(${EASE_UI.join(", ")})`;

/**
 * Route change as a plain fade (W1 BK3, reference parity). The LEAVING page
 * starts to fade out (~1.0s) here on the click of an internal link (first paint
 * after input), not when the route resolves; the entering page fades in over
 * ~1.1s through the `.page-enter` CSS keyframe on each page root.
 * One lasting wrapper, no key and no AnimatePresence: the route gives new
 * children at once, so a keyed wrapper built the new page twice (inside the
 * leaving wrapper, then again after the exit) and lost what was typed meanwhile.
 * Reduced motion: no exit, no entry animation.
 * YL-041: a plain CSS transition. An animation library did this one fade: some 6 KB before the first view, 19 KB after it.
 * After a client navigation focus moves to <main> (tabIndex -1) so keyboard and
 * screen-reader users start at the new page, not on the link they activated.
 */
export function PageTransition({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const lastPath = useRef(pathname);
  // "back": a navigation that never landed or was taken back, the old page returns softly.
  const [fade, setFade] = useState<"shown" | "leaving" | "back">("shown");
  // WEB-008: "initial" for the server HTML and the first client render, "nav"
  // from the first route change on. globals.css skips the `.page-enter` fade
  // under "initial" so the first load shows the page at first paint. Derived
  // during render (React's own pattern for state that follows a prop) so the
  // FIRST committed render of a new route already says "nav": the entering page
  // keeps its fade, including Back/Forward and a return to the first path.
  const [entry, setEntry] = useState({ pathname, navigated: false });
  if (entry.pathname !== pathname) {
    setEntry({ pathname, navigated: true });
    setFade("shown"); // in the same commit as the new page: opaque at once
  }
  const routeEntry = entry.navigated ? "nav" : "initial";

  useEffect(() => {
    let reset: number | undefined;
    const onClick = (event: MouseEvent) => {
      if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor || (anchor.target && anchor.target !== "_self") || anchor.hasAttribute("download")) return;
      const url = new URL(anchor.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      window.clearTimeout(reset);
      if (url.pathname === window.location.pathname) {
        // same page or #hash jump: no fade, and one that runs for an earlier click ends, because no new page may come
        setFade((now) => (now === "leaving" ? "back" : now));
        return;
      }
      setFade("leaving");
      // a navigation that never lands must not leave the page faded out
      reset = window.setTimeout(() => setFade((now) => (now === "leaving" ? "back" : now)), 5000);
    };
    // Back from a file of this site (security.txt): the browser shows the page as it was left, faded out
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) setFade("shown");
    };
    document.addEventListener("click", onClick);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      document.removeEventListener("click", onClick);
      window.removeEventListener("pageshow", onPageShow);
      window.clearTimeout(reset);
    };
  }, []);

  useEffect(() => {
    if (pathname === lastPath.current) return;
    lastPath.current = pathname;
    if (window.location.hash) return; // a #hash target decides focus and scroll
    document.getElementById("main-content")?.focus({ preventScroll: true });
  }, [pathname]);

  return (
    // Opacity only: a transform or filter here would make this wrapper the
    // containing block of `position: fixed` descendants (journey stage).
    <div
      data-route-entry={routeEntry}
      style={{ opacity: fade === "leaving" ? 0 : 1, transition: fade === "shown" ? "none" : EXIT }}
    >
      {children}
    </div>
  );
}
