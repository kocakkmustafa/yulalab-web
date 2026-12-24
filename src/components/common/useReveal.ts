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
   * unchanged: hidden once hydrated, revealed by the observer on scroll.
   * Without it the same holds for the first document only.
   */
  skipInView?: boolean;
};

function isOnFirstScreen(node: HTMLElement) {
  const box = node.getBoundingClientRect();
  return box.bottom > 0 && box.top < window.innerHeight;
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
          }
        }
      },
      { threshold, rootMargin },
    );
    io.observe(node);
    return () => io.disconnect();
  }, [threshold, rootMargin, skipInView]);

  return { ref, ready, seen, className: `reveal${ready ? " is-ready" : ""}${seen ? " is-in" : ""}` } as const;
}
