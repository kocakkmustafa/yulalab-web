"use client";

import { useEffect, useState, type ComponentType } from "react";
import { afterFirstView } from "@/lib/after-first-view";
import { LESS_MOTION, sceneAllowed } from "./scene";

/**
 * YL-106 (WEB-022): decides whether the scroll scene behind the projects list is fetched. The drawing is not in the
 * first load, only this decision is; it comes after the first view and never before the page has loaded, and it goes again
 * when the visitor asks for less movement.
 */
export function ScrollScene() {
  const [Layer, setLayer] = useState<ComponentType | null>(null);
  useEffect(() => {
    const quiet = window.matchMedia(LESS_MOTION);
    let gone = false;
    let cancel = () => {};
    const fetchLayer = () => {
      import("./SceneLayer").then(
        ({ SceneLayer }) => { if (!gone && sceneAllowed()) setLayer(() => SceneLayer); },
        () => undefined, // Decoration only: without it the list is whole.
      );
    };
    const decide = () => {
      cancel();
      if (!sceneAllowed()) return setLayer(null);
      // An early touch of the page must not fetch it while the page itself is still loading.
      const start = () => { cancel = afterFirstView(fetchLayer); };
      if (document.readyState === "complete") return start();
      window.addEventListener("load", start, { once: true });
      cancel = () => window.removeEventListener("load", start);
    };
    decide();
    quiet.addEventListener("change", decide);
    return () => {
      gone = true;
      cancel();
      quiet.removeEventListener("change", decide);
    };
  }, []);
  return Layer ? <Layer /> : null;
}
