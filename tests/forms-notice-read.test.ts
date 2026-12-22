import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SUPPORTED_LOCALES } from "@/i18n/locales";

/**
 * YL-063: the box in the contact and the Studio form says that the privacy notice was READ. No text of the two forms asks
 * for agreement, consent or acceptance. Per language: the word for "read" that must be there, and the words that must not.
 */
const WORDS: Record<string, [read: RegExp, agree: RegExp]> = {
  ar: [/قرأت/, /أوافق|الموافقة|موافق|أقبل/],
  de: [/gelesen/, /stimme|zustimm|einwillig|einverstanden|akzept/i],
  en: [/have read/, /agree|consent|accept|approve/i],
  "es-419": [/Leí|leíste/, /acept|consent|autoriz|de acuerdo/i],
  fr: [/\blu\b/, /accept|consent|d’accord|autoris/i],
  hi: [/पढ़ी है/, /सहमति|सहमत|स्वीकार/],
  id: [/telah membaca/, /setuju|izin/i],
  it: [/letto/, /accett|consen|acconsent|autorizz/i],
  ja: [/読みました|読んだ/, /同意|承諾|承認/],
  ko: [/읽었/, /동의|승인|수락/],
  pl: [/przeczyta/i, /zgadzam|zgod|akcept/i],
  "pt-BR": [/\bLi\b|\bleu\b/, /aceit|concord|consent|autoriz/i],
  tr: [/okudu/, /kabul|onay|rıza|izin/i],
  "zh-Hans": [/已阅读/, /同意|许可|接受(?!申请)/],
};

describe.each(SUPPORTED_LOCALES)("%s", (locale) => {
  const messages = JSON.parse(readFileSync(path.resolve(import.meta.dirname, `../messages/${locale}.json`), "utf8"));
  const [read, agree] = WORDS[locale];

  it("the box and its error say read, in both forms, and nothing asks to agree", () => {
    for (const form of [messages.leadForm, messages.studio.form]) {
      for (const text of [form.consent, form.errors.consent]) expect(text).toMatch(read);
      expect(form.consentLink).not.toMatch(agree);
      for (const text of [form.consent, ...Object.values(form.errors as Record<string, string>)]) expect(text).not.toMatch(agree);
    }
    // The contact form names the date of the notice, which is also what is stored.
    expect(messages.leadForm.consent.split("{version}")).toHaveLength(2);
  });
});
