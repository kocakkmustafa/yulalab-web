import { LINE_ID, LINE_SCRIPT, SAVED_LANGUAGE_SCRIPT } from "@/i18n/language-line";
import { LanguageLineLate } from "./LanguageLineLate";
import "./language-line.css";

// Filled in by the script before the first paint; React leaves what it finds there.
const AS_FOUND = { __html: "" };

/** First in the head of a page without a language: whoever chose one gets the page in it. Server only, the texts never reach a browser file. */
export function SavedLanguage() {
  return <script data-language="" dangerouslySetInnerHTML={{ __html: SAVED_LANGUAGE_SCRIPT }} />;
}

/**
 * One quiet line for a visitor whose browser speaks another of our languages (src/i18n/language-line.ts), only on pages
 * without a language in the address. Over the lower edge; it waits while the question about counting is open (MeasurementChoice.tsx).
 */
export function LanguageLine() {
  return (
    <>
      <nav
        id={LINE_ID}
        hidden
        suppressHydrationWarning
        className="fixed inset-x-0 bottom-0 z-[80] flex items-center justify-between gap-3 border-t border-ink-300 bg-ink-900 px-[clamp(24px,3.5vw,50px)] text-[15px] text-ink-50"
      >
        {/* eslint-disable-next-line jsx-a11y/anchor-has-content, jsx-a11y/anchor-is-valid -- the script gives both */}
        <a suppressHydrationWarning className="focusable inline-flex min-h-[44px] items-center py-2 underline underline-offset-4" dangerouslySetInnerHTML={AS_FOUND} />
        <button type="button" suppressHydrationWarning className="focusable min-h-[44px] min-w-[44px] text-xl">×</button>
      </nav>
      <script data-language="" dangerouslySetInnerHTML={{ __html: LINE_SCRIPT }} />
      <LanguageLineLate />
    </>
  );
}
