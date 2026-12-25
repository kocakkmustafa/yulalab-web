"use client";

import { useEffect } from "react";
import { LINE_ID } from "@/i18n/line-id";

/**
 * The not-found page is drawn whole by React, and a script React makes does not run. There the two scripts of
 * LanguageLine.tsx are run once more from their own text; on every other page they have run long before.
 */
export function LanguageLineLate() {
  useEffect(() => {
    if (document.getElementById(LINE_ID)?.dataset.read !== undefined) return;
    for (const { textContent } of document.querySelectorAll("script[data-language]")) {
      const script = document.createElement("script");
      script.textContent = textContent;
      document.body.append(script);
      script.remove();
    }
  }, []);
  return null;
}
