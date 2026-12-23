import { describe, expect, it } from "vitest";
import { MEASUREMENT_TEXTS } from "@/data/measurement-choice-texts";
import { PRESS_TEXTS } from "@/data/press-texts";
import { VERIFICATION_COPY } from "@/data/verification-copy";
import { THEME_COPY } from "@/components/theme/theme-copy";
import { SUPPORTED_LOCALES, type Locale } from "@/i18n/locales";
import { PROCESS_MAILS } from "@/server/process-mails";

/**
 * YL-029: `verify:translations` reads messages/**. The texts below stand in TypeScript files, so it does not see them.
 * Here every language must have every key, filled, and no text that is still the English one, except the words
 * written out in SAME. An entry that is no longer needed is red too.
 */
type Texts = Readonly<Record<string, string>>;
const mail = (locale: Locale): Texts => {
  const { subject, heading, paragraphs, action } = PROCESS_MAILS.data_request_verification.texts[locale];
  return { subject, heading, action, ...Object.fromEntries(paragraphs.map((text, i) => [`paragraphs.${i}`, text])) };
};
const SOURCES: Readonly<Record<string, (locale: Locale) => Texts>> = {
  press: (locale) => PRESS_TEXTS[locale],
  measurement: (locale) => MEASUREMENT_TEXTS[locale],
  verification: (locale) => VERIFICATION_COPY[locale],
  theme: (locale) => THEME_COPY[locale],
  mail,
};
/** Names and words that are written the same in that language: `source.key` to the languages. */
const SAME: Readonly<Record<string, readonly Locale[]>> = {
  "measurement.no": ["es-419", "it"],
  "press.appStore": SUPPORTED_LOCALES.filter((locale) => locale !== "en"),
  "press.contactTitle": ["fr"],
  "press.format": ["de", "fr", "id", "pl"],
  "press.stBeta": ["tr", "es-419", "pt-BR", "de", "it", "id", "pl"],
  "press.version": ["de", "fr"],
  "theme.system": ["de", "pl"],
};

describe("texts that stand in TypeScript files", () => {
  it.each(Object.keys(SOURCES))("%s: every language has every key, filled", (source) => {
    const keys = Object.keys(SOURCES[source]("en")).sort();
    expect(keys.length).toBeGreaterThan(0);
    for (const locale of SUPPORTED_LOCALES) {
      const texts = SOURCES[source](locale);
      expect(Object.keys(texts).sort(), locale).toEqual(keys);
      for (const [key, value] of Object.entries(texts)) expect(value.trim(), `${locale} ${key}`).not.toBe("");
    }
  });

  it("no text is still the English one, except the words written out here", () => {
    const found: Record<string, Locale[]> = {};
    for (const [source, texts] of Object.entries(SOURCES)) {
      const english = texts("en");
      for (const locale of SUPPORTED_LOCALES) {
        if (locale === "en") continue;
        for (const [key, value] of Object.entries(texts(locale))) {
          if (value === english[key]) (found[`${source}.${key}`] ??= []).push(locale);
        }
      }
    }
    expect(found).toEqual(SAME);
  });
});
