"use client";

import { MONO_LATER_SCRIPT } from "@/lib/mono-later";
import { PAGE_FILES_SCRIPT } from "@/lib/page-files";
import { PAGE_WITHOUT_3D_SCRIPT } from "@/lib/page-without-3d";
import { SECTION_AT_ONCE_SCRIPT } from "@/lib/section-at-once";
import { THEME_BOOTSTRAP } from "@/lib/theme";

const TEXTS = {
  // Stands in the head of every page, so the way to a #name is in it too.
  monoLater: SECTION_AT_ONCE_SCRIPT + MONO_LATER_SCRIPT,
  pageFiles: PAGE_FILES_SCRIPT,
  theme: THEME_BOOTSTRAP,
  without3d: PAGE_WITHOUT_3D_SCRIPT,
};

// One object for all renders: React writes a new one into the page, an equal one it leaves.
const AS_FOUND = { __html: "" };

/**
 * An inline script of ours, in the HTML once (YL-041).
 *
 * Written by a server component it stands in every page twice: as the script that runs, and again in the data React
 * keeps for the page. Here the text is written with the HTML only. The browser runs it from there, long before React;
 * React leaves the text of a script it finds alone, and a script made by React would not run, so it gets none.
 * The theme script is the one text here that a browser file carries too: ThemeProvider needs its module.
 * The speed measurement (src/lib/field-speed.ts) is not written here: its text may not reach a browser file.
 */
export function InlineScript({ name }: { name: keyof typeof TEXTS }) {
  // Fixed texts of the repository, no value from outside.
  return <script suppressHydrationWarning dangerouslySetInnerHTML={typeof window === "undefined" ? { __html: TEXTS[name] } : AS_FOUND} />;
}
