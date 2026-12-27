"use client";

import { MONO_LATER_SCRIPT } from "@/lib/mono-later";
import { PAGE_FILES_SCRIPT } from "@/lib/page-files";
import { PAGE_WITHOUT_3D_SCRIPT } from "@/lib/page-without-3d";

const TEXTS = {
  monoLater: MONO_LATER_SCRIPT,
  pageFiles: PAGE_FILES_SCRIPT,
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
 * `words`: what the script may say in the language of the page, on its element.
 * The theme script stays in the layout: the speed measurement hangs on it and may not reach a browser file.
 */
export function InlineScript({ name, words }: { name: keyof typeof TEXTS; words?: { text: string; reload: string } }) {
  // Fixed texts of the repository, no value from outside.
  return <script data-text={words?.text} data-reload={words?.reload} suppressHydrationWarning dangerouslySetInnerHTML={typeof window === "undefined" ? { __html: TEXTS[name] } : AS_FOUND} />;
}
