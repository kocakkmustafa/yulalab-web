"use client";

import { useEffect } from "react";

/**
 * YL-028: opens the question a link points at (/support#ostinato-audio). Without a script the browser still scrolls
 * to the question and the visitor opens it; this only saves that one step.
 */
export function OpenLinkedQuestion() {
  useEffect(() => {
    const open = () => {
      const target = document.getElementById(window.location.hash.slice(1));
      if (target instanceof HTMLDetailsElement) target.open = true;
    };
    open();
    window.addEventListener("hashchange", open);
    return () => window.removeEventListener("hashchange", open);
  }, []);
  return null;
}
