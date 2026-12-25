import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SUPPORTED_LOCALES, type Locale } from "@/i18n/locales";
import {
  answerLocaleFor,
  isProcessLocale,
  PROCESS_FALLBACK_LOCALE,
  PROCESS_LOCALES,
  processLocaleFor,
  STAFF_PROCESS_LOCALE,
  type ProcessLocale,
  UNSTATED_PROCESS_LOCALE,
} from "@/i18n/process-locale";
import { deletionRequestPayload } from "@/lib/forms/deletion-request";
import { leadLanguages, supportsLeadIntake } from "@/lib/forms/lead-submission";
import { validateStudioApplication, type StudioApplication } from "@/lib/studio";
import { dataRequestVerificationUrl } from "@/server/data-request-token";
import { personMailLocale } from "@/server/process-mails";

/**
 * YL-065 a: the display language (14) and the process language, one contract.
 * The expected values are written out, not computed, so a changed rule is seen.
 */
const EXPECTED: Record<Locale, ProcessLocale> = {
  tr: "tr", en: "en", "es-419": "en", "pt-BR": "en", de: "en", fr: "en", ja: "en", ar: "en",
  it: "en", ko: "en", id: "en", pl: "en", hi: "en", "zh-Hans": "en",
};
const UNKNOWN = ["TR", "En", "en-US", "tr-TR", "xx", "zh", "", " tr", "__proto__", "constructor"];
const ROOT = path.resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");

describe("the contract", () => {
  it("knows two process languages, English for the rest, Turkish for our own inbox", () => {
    expect(PROCESS_LOCALES).toEqual(["tr", "en"]);
    expect(PROCESS_FALLBACK_LOCALE).toBe("en");
    expect(STAFF_PROCESS_LOCALE).toBe("tr");
    expect(UNSTATED_PROCESS_LOCALE).toBe("tr");
    expect(Object.keys(EXPECTED).sort()).toEqual([...SUPPORTED_LOCALES].sort());
  });

  it.each(UNKNOWN)("refuses the unknown value %j and maps it to the fallback only for a page", (value) => {
    expect(isProcessLocale(value)).toBe(false);
    expect(processLocaleFor(value)).toBe("en");
  });

  it.each([undefined, null, 1, {}, ["tr"]])("refuses the non-string %j", (value) => {
    expect(isProcessLocale(value)).toBe(false);
  });
});

describe.each(SUPPORTED_LOCALES)("page language %s", (locale) => {
  const own = EXPECTED[locale] === locale;

  it("maps to its process language in the deletion request", () => {
    expect(processLocaleFor(locale)).toBe(EXPECTED[locale]);
    expect(isProcessLocale(locale)).toBe(own);
    expect(deletionRequestPayload({ email: "a@b.co", product: "lifeos", locale }).locale).toBe(EXPECTED[locale]);
  });

  it("opens the lead and studio forms, and sends the process language beside the page language", () => {
    expect(supportsLeadIntake(locale)).toBe(true);
    expect(leadLanguages(locale)).toEqual({ locale: EXPECTED[locale], displayLocale: locale });
    const application: StudioApplication = {
      name: "Ada", email: "a@b.co", problem: "A problem", budgetBand: "unsure", timing: "now",
      decisionRole: "founder", locale: locale as ProcessLocale,
    };
    expect(validateStudioApplication(application)).toEqual(own ? [] : ["locale"]);
  });
});

describe("reading a stored record (answerLocaleFor)", () => {
  it.each(["tr", "en"])("an old row (no page language) means what it meant: %s", (stored) => {
    for (const display of [null, undefined, "", "xx", "TR", "de-DE"]) expect(answerLocaleFor(display, stored)).toBe(stored);
  });

  it("a recorded page language decides, also when the stored language is gone", () => {
    for (const locale of SUPPORTED_LOCALES) {
      expect(answerLocaleFor(locale, EXPECTED[locale])).toBe(EXPECTED[locale]);
      expect(answerLocaleFor(locale, undefined)).toBe(EXPECTED[locale]);
    }
  });

  it("never disagrees with the language of our own mail text, except where that has a text and we do not", () => {
    for (const stored of PROCESS_LOCALES) {
      for (const display of [...SUPPORTED_LOCALES, null, "", "xx"]) {
        const mail = personMailLocale(stored, display);
        expect(answerLocaleFor(display, stored), `${display}/${stored}`).toBe(isProcessLocale(mail) ? mail : "en");
      }
    }
  });

  it.each([null, undefined, "de", "", 7])("neither known (%j): null, held for a person", (stored) => {
    expect(answerLocaleFor(null, stored)).toBeNull();
  });
});

describe("the link in the verification mail", () => {
  const token = "a".repeat(104);
  it("opens the page in the process language", () => {
    expect(dataRequestVerificationUrl(token, "tr")).toBe(`https://yulalab.com/tr/data-request/verify#token=${token}`);
    expect(dataRequestVerificationUrl(token, "en")).toBe(`https://yulalab.com/en/data-request/verify#token=${token}`);
  });
});

describe("the stored column", () => {
  it("leads.locale accepts exactly the process languages: widen the CHECK before PROCESS_LOCALES", () => {
    const checks = readdirSync(path.join(ROOT, "db/migrations")).sort().flatMap((file) => {
      const sql = read(`db/migrations/${file}`);
      const table = /CREATE TABLE (?:IF NOT EXISTS )?leads \([\s\S]*?\n\);/.exec(sql)?.[0] ?? "";
      const later = /CONSTRAINT leads_locale_check\s+CHECK \([^;]*;/.exec(sql)?.[0] ?? "";
      return [table, later].flatMap((text) => /\blocale[^,]*?IN\s*\(([^)]*)\)/.exec(text)?.[1] ?? []);
    });
    expect(checks.length).toBeGreaterThan(0);
    const values = [...(checks.at(-1) ?? "").matchAll(/'([^']+)'/g)].map((match) => match[1]);
    expect(values).toEqual([...PROCESS_LOCALES]);
  });
});

/**
 * A place that decides the language on its own is red here. The counts are
 * exact on purpose: a file that starts to use the contract leaves the list.
 */
describe("no place maps on its own", () => {
  const OWN_RULE = new RegExp([
    /"tr"\s*[|,]\s*"en"/, /"en"\s*[|,]\s*"tr"/, /[!=]==?\s*"(?:tr|en)"/, /"(?:tr|en)"\s*[!=]==?/,
    /\?\?\s*"(?:tr|en)"/, /\blocale:\s*"(?:tr|en)"/, /\bcase\s+"(?:tr|en)"/,
  ].map((rule) => rule.source).join("|"), "g");
  const KNOWN: Record<string, number> = {
    // Not a process language: the event column before 0006, page addresses, display text, option labels.
    "src/app/[locale]/consulting/page.tsx": 1,
    "src/app/[locale]/contact/page.tsx": 1,
    "src/app/[locale]/delete-account/lifeos/page.tsx": 1,
    "src/app/[locale]/delete-account/motion/page.tsx": 1,
    "src/app/[locale]/studio/page.tsx": 2,
    "src/app/api/events/route.ts": 2,
    "src/components/contact/LeadForm.tsx": 1,
    "src/components/legal/WhatChanged.tsx": 3,
    "src/lib/studio.ts": 2,
  };
  const walk = (dir: string): string[] =>
    readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
      if (entry.isDirectory()) return walk(`${dir}/${entry.name}`);
      return /\.tsx?$/.test(entry.name) ? [`${dir}/${entry.name}`] : [];
    });

  it.each([
    'x === "tr"', '"tr" !== x', '["tr", "en"].includes(x)', 'case "en":', 'x ?? "tr"', 'type L = "tr" | "en"', '{ locale: "en" }',
  ])("sees the form %s", (code) => {
    expect(code.match(OWN_RULE)).toHaveLength(1);
  });

  it("only the listed places compare with tr or en", () => {
    const pages = ["consulting", "contact", "data-request", "delete-account", "studio"].map((page) => `src/app/[locale]/${page}`);
    const dirs = [
      ...pages, "src/server", "src/app/api", "src/lib/forms",
      "src/components/contact", "src/components/studio", "src/components/legal",
    ];
    const files = [...dirs.flatMap(walk), "src/lib/studio.ts"];
    const found = files
      .map((file) => [file, read(file).match(OWN_RULE)?.length ?? 0] as const)
      .filter(([, count]) => count > 0);
    expect(Object.fromEntries(found)).toEqual(KNOWN);
  });
});
