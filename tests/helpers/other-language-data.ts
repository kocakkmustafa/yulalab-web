import { vi } from "vitest";

/**
 * Lets `Intl` answer like an engine whose language data gives the plain locale "ar" Arabic-Indic digits.
 * A numbering system asked for by name is kept. Undo it with `vi.unstubAllGlobals()`.
 */
export function otherLanguageData(): void {
  const real = Intl;
  const arabic = (locale: unknown) => (typeof locale === "string" && /^ar(?!.*-u-)/.test(locale) ? `${locale}-u-nu-arab` : locale);
  const other = (name: "NumberFormat" | "DateTimeFormat") =>
    new Proxy(real[name], { construct: (target, [locale, ...rest]) => Reflect.construct(target, [arabic(locale), ...rest]) });
  vi.stubGlobal("Intl", Object.create(real, {
    NumberFormat: { value: other("NumberFormat") },
    DateTimeFormat: { value: other("DateTimeFormat") },
  }));
}
