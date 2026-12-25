"use client";

import { usePathname } from "@/i18n/navigation";
import { DEFAULT_LOCALE, LOCALE_LABELS, localePath, SUPPORTED_LOCALES } from "@/i18n/locales";

/** The language menu and the line of LanguageLine.tsx need script; these links to the same page do not. */
export function LanguagesWithoutScript() {
  const page = usePathname();
  return (
    <noscript>
      <nav aria-label="Languages" className="flex flex-wrap gap-3 bg-ink-900 px-[clamp(24px,3.5vw,50px)] py-5 text-ink-50">
        {SUPPORTED_LOCALES.filter((l) => l !== DEFAULT_LOCALE).map((l) => (
          <a key={l} href={localePath(l, page)} hrefLang={l} lang={l} dir={l === "ar" ? "rtl" : "ltr"} className="underline">{LOCALE_LABELS[l]}</a>
        ))}
      </nav>
    </noscript>
  );
}
