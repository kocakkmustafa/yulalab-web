"use client";

import { useEffect } from "react";
import { DEFAULT_LOCALE } from "@/i18n/locales";
import { LINE_ID } from "@/i18n/line-id";
import { SAVED_LANGUAGE_SCRIPT } from "@/i18n/saved-language";
import "./language-line.css";

// Found in the page and left alone: React writes a text into neither of them again.
const AS_FOUND = { __html: "" };

/** Runs a fixed text of the repository as a script of the page; a script that React makes does not run. */
function run(text: string) {
  const script = document.createElement("script");
  script.textContent = text;
  document.body.append(script);
  script.remove();
}

/**
 * First in the head of a page without a language: whoever chose one gets the page in it. As in InlineScript.tsx the text is
 * written with the HTML only, not a second time into the data React keeps for the page.
 */
export function SavedLanguage() {
  return <script suppressHydrationWarning dangerouslySetInnerHTML={typeof window === "undefined" ? { __html: SAVED_LANGUAGE_SCRIPT } : AS_FOUND} />;
}

/**
 * One quiet line for a visitor whose browser speaks another of our languages (src/i18n/language-line.ts), only on pages
 * without a language in the address. Over the lower edge; it waits while the question about counting is open (MeasurementChoice.tsx).
 *
 * The page holds the empty line. Its texts in 13 languages come from a file of their own, and only for a browser whose first
 * language is not English: in the page they were 2 KB for everybody (e2e/experience-first-view.spec.ts holds the limit).
 */
export function LanguageLine() {
  useEffect(() => {
    // The not-found page is drawn whole by React, so the script in its head has not run. Where it has, it hides the page and moves.
    if (document.documentElement.style.visibility !== "hidden") run(SAVED_LANGUAGE_SCRIPT);
    if (navigator.languages?.[0]?.toLowerCase().split("-")[0] === DEFAULT_LOCALE) return;
    void import("@/i18n/language-line").then(({ LINE_SCRIPT }) => {
      if (document.getElementById(LINE_ID)?.dataset.read === undefined) run(LINE_SCRIPT);
    }, () => {}); // Without the file there is no line; the language menu stays.
  }, []);
  return (
    <nav id={LINE_ID} hidden suppressHydrationWarning>
      {/* eslint-disable-next-line jsx-a11y/anchor-has-content, jsx-a11y/anchor-is-valid -- the script gives both */}
      <a suppressHydrationWarning className="focusable" dangerouslySetInnerHTML={AS_FOUND} />
      <button type="button" suppressHydrationWarning className="focusable">×</button>
    </nav>
  );
}
