"use client";

import { usePathname } from "@/i18n/navigation";
import { DEFAULT_LOCALE, LOCALE_LABELS, localePath, SUPPORTED_LOCALES, type Locale } from "@/i18n/locales";

/** The language menu and the line of LanguageLine.tsx need script; these links to the same page do not. English names all others, every other language names English. */
export function LanguagesWithoutScript({ locale }: { locale: Locale }) {
  const page = usePathname();
  const languages: readonly Locale[] = locale === DEFAULT_LOCALE ? SUPPORTED_LOCALES.filter((l) => l !== DEFAULT_LOCALE) : [DEFAULT_LOCALE];
  return (
    <noscript>
      <nav aria-label="Languages" className="bg-ink-900 lang-list">
        {languages.map((l) => (
          <a key={l} href={localePath(l, page)} hrefLang={l} lang={l} dir={l === "ar" ? "rtl" : "ltr"} className="underline">{LOCALE_LABELS[l]}</a>
        ))}
      </nav>
    </noscript>
  );
}
