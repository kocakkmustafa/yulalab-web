"use client";

import { useEffect, useState, type ComponentType } from "react";
import { afterFirstView } from "@/lib/after-first-view";
import { LESS_MOTION, sceneAllowed } from "./scene";

/**
 * YL-106 (WEB-022): decides whether the scroll scene behind the projects list is fetched. Nothing of it is in the first
 * load; it comes after the first view, and it goes again when the visitor asks for less movement.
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
      if (sceneAllowed()) cancel = afterFirstView(fetchLayer);
      else setLayer(null);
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
