"use client";

import { useEffect } from "react";

/**
 * YL-028: opens the question a link points at (/support#ostinato-audio). Without a script the browser still scrolls
 * to the question and the visitor opens it; this only saves that one step. On arrival it also moves the focus to the
 * linked question or product: PageTransition leaves the focus to the target when the address carries a hash.
 */
export function OpenLinkedQuestion() {
  useEffect(() => {
    const open = () => {
      const target = document.getElementById(window.location.hash.slice(1));
      if (target instanceof HTMLDetailsElement) target.open = true;
      return target;
    };
    const target = open();
    // Not when the visitor already stands somewhere on this page (a slow first load).
    if (target && !target.closest(".page-enter")?.contains(document.activeElement)) {
      (target.querySelector<HTMLElement>(":scope > summary") ?? target).focus({ preventScroll: true });
    }
    window.addEventListener("hashchange", open);
    return () => window.removeEventListener("hashchange", open);
  }, []);
  return null;
}
