"use client";

import { useEffect, useRef, useState } from "react";

type Options = {
  threshold?: number;
  rootMargin?: string;
  /**
   * WEB-008: when the element is already on the first screen at mount, leave
   * it as the server rendered it (no hide-then-show). Its entrance, if any, is
   * a pure CSS animation that starts at first paint (`.word:not(.is-ready)`),
   * so it never waits for hydration. Elements below the first screen are
   * hidden once hydrated and revealed on scroll: by the observer, or when
   * the page comes to rest with them in the window.
   * Without it the same holds for the first document only.
   */
  skipInView?: boolean;
};

/** So long without a scroll or a move of the page counts as rest. */
const REST_MS = 150;

function isOnFirstScreen(node: HTMLElement) {
  const box = node.getBoundingClientRect();
  // A block that waits for its entrance is drawn a little lower (globals.css): what counts is its own place.
  const lower = parseFloat(getComputedStyle(node).transform.split(",")[5]) || 0;
  return box.bottom - lower > 0 && box.top - lower < window.innerHeight;
}

/**
 * IntersectionObserver-driven reveal hook.
 * Returns a ref + class string. Apply the class to the element you want to reveal,
 * pair with the .reveal CSS in globals.css.
 */
export function useReveal({
  threshold = 0.1,
  rootMargin = "0px 0px -10% 0px",
  skipInView = false,
}: Options = {}) {
  const ref = useRef<HTMLElement | null>(null);
  const [seen, setSeen] = useState(false);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const node = ref.current;
    if (!node || typeof IntersectionObserver === "undefined") return;
    // Server content remains visible until this optional enhancement exists.
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    // YL-085: what the first document already shows is never hidden again, or the first text would go and come back.
    // After a change to another page (PageTransition says "nav") the entrance plays as before; the same page in another
    // language still counts as the first one, as it does for the page fade.
    if (isOnFirstScreen(node) && (skipInView || node.closest('[data-route-entry="initial"]'))) return;
    setReady(true);
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setSeen(true);
            io.unobserve(node);
            stop();
          }
        }
      },
      { threshold, rootMargin },
    );
    io.observe(node);
    // YL-085: the observer leaves out the lowest part of the window, so a block that came to rest there stayed hidden until
    // somebody scrolled on, after a click even the name of a product. At rest nothing in the window waits any more. Asked
    // two frames after the start, as early as the observer reports (the page may still be on its way up), and again when a scroll, a change of the window, a late
    // move of the page (a typeface, a picture) or the fade of a new page is over.
    const showIfInWindow = () => {
      if (!isOnFirstScreen(node)) return;
      setSeen(true);
      stop();
    };
    let timer: number | undefined;
    const afterRest = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(showIfInWindow, REST_MS);
    };
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(showIfInWindow); });
    window.addEventListener("scroll", afterRest, { passive: true });
    window.addEventListener("resize", afterRest);
    document.addEventListener("animationend", afterRest);
    const moved = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(afterRest);
    moved?.observe(document.body);
    function stop() {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      window.removeEventListener("scroll", afterRest);
      window.removeEventListener("resize", afterRest);
      document.removeEventListener("animationend", afterRest);
      moved?.disconnect();
      io.disconnect();
    }
    return stop;
  }, [threshold, rootMargin, skipInView]);

  return { ref, ready, seen, className: `reveal${ready ? " is-ready" : ""}${seen ? " is-in" : ""}` } as const;
}
