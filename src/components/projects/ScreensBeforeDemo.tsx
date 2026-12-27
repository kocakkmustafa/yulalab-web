"use client";

import { useEffect, useRef } from "react";

/**
 * The plan demo below the app screens promises that using it sends nothing. A lazy picture beside it would be asked
 * for by the scroll that brings the demo into view, so its request would fall into the use of the demo.
 *
 * This asks for the pictures of its own section in the first effect after hydration. The demo's buttons appear only
 * in a render AFTER the same round of effects (`PlanPicker`: `ready`), so every request starts before the demo can be
 * used and none starts because of it. The boxes are reserved by the pictures' own size, so nothing moves. Without
 * JavaScript the pictures stay lazy, and there is no demo to use.
 */
export function ScreensBeforeDemo() {
  const mark = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    for (const img of mark.current?.closest("[data-product-screens]")?.querySelectorAll("img") ?? []) img.setAttribute("loading", "eager");
  }, []);
  return <span ref={mark} hidden />;
}
