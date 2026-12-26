"use client";

import { InlineScript } from "@/components/common/InlineScript";
import { holdEarlyTaps } from "@/lib/early-taps";

// While this file is read: it stands beside the opening, so React has to read it before it can take over the page.
if (typeof window !== "undefined") holdEarlyTaps();

/** Behind the 3D opening, only on a build with it on. What the script does: src/lib/page-without-3d.ts. */
export function PageWithout3d() {
  return <InlineScript name="without3d" />;
}
