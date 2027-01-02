"use client";

import { fieldSpeedScript } from "@/lib/field-speed";

// One object for all renders: React writes a new one into the page, an equal one it leaves.
const AS_FOUND = { __html: "" };

/**
 * The speed measurement's inline script, in the HTML once (the way InlineScript.tsx writes its texts). Written by a server
 * component it stood in every page twice: as the script that runs and again in the data React keeps for the page.
 * The text comes from src/lib/field-speed.ts on the server only: the branch is dropped from every browser file.
 * The layout renders this only while the measurement is on.
 */
export function SpeedScript() {
  const html = typeof window === "undefined"
    ? { __html: fieldSpeedScript() }
    : AS_FOUND;
  return <script suppressHydrationWarning dangerouslySetInnerHTML={html} />;
}
