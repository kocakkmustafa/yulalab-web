import { readFileSync } from "node:fs";
import path from "node:path";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { LEGAL_PLACES } from "@/data/legal-places";
import { LEGAL_COMPANIES, LEGAL_COMPANY_CHOICES, LEGAL_COMPANY_NAMES, LEGAL_RECIPIENT_NAMES, LEGAL_RECIPIENTS } from "@/data/legal-recipients";
import { LEGAL_STEP_AFTER, LEGAL_STEP_NAMES, LEGAL_STEPS, LEGAL_TEXT_DAY } from "@/data/legal-steps";
import type { LegalDocKey } from "@/data/legal-versions";
import { MAIL_PROVIDER } from "@/data/mail-provider-switch";
import { MAIL_SENDER_NAMES } from "@/data/privacy-facts";
import { NEXT_NOTICE_VERSION, PRIVACY_NOTICE_LIVE } from "@/data/privacy-notice-switch";
import { TERMS_NOTICE_DAYS, TERMS_STARTS } from "@/data/terms-starts";
import { SUPPORTED_LOCALES, type Locale } from "@/i18n/locales";
import { legalDayProblems } from "@/lib/legal-text";
import { partsOf } from "./helpers/next-texts-on";

vi.mock("next-intl/server", async () => {
  const { createTranslator } = await import("next-intl");
  return {
    setRequestLocale: vi.fn(),
    getTranslations: async ({ locale, namespace }: { locale: string; namespace: string }) => createTranslator({ locale, namespace, messages: MESSAGES[locale] }),
  };
});
vi.mock("@/i18n/navigation", () => ({ Link: "a" }));

/**
 * YL-110: the facts that are filled in when the finished site moves. Most tests hold one state, so that filling them in changes no
 * result: helpers/texts-before.ts, helpers/sender-sendgrid.ts and legal-text.test.tsx. The other half is here:
 *  the facts of the repository   empty or complete, never half; the pages are made with whatever they are;
 *  the day, made up              the switch on and Google as the sender, which those tests do not have together.
 */
const DAY = "2099-01-05";
const root = path.resolve(import.meta.dirname, "..");
const MESSAGES = Object.fromEntries(SUPPORTED_LOCALES.map((locale) => [locale, JSON.parse(readFileSync(path.join(root, `messages/${locale}.json`), "utf8"))]));
const PLACE = Object.fromEntries(SUPPORTED_LOCALES.map((locale) => [locale, `Made-up place ${locale.replace(/[^A-Za-z]/g, "")}`])) as Record<Locale, string>;

type PageModule = { default: (props: { params: Promise<{ locale: string }> }) => Promise<ReactElement> };
const PAGES: Record<string, { load: () => Promise<unknown>; doc?: LegalDocKey; form?: "lifeos" | "motion" }> = {
  privacy: { load: () => import("@/app/[locale]/privacy/page") },
  terms: { load: () => import("@/app/[locale]/terms/page"), doc: "terms" },
  motion: { load: () => import("@/app/[locale]/privacy/motion/page"), doc: "privacy-motion" },
  lifeos: { load: () => import("@/app/[locale]/privacy/lifeos/page"), doc: "privacy-lifeos" },
  braavolabs: { load: () => import("@/app/[locale]/privacy/braavolabs/page"), doc: "privacy-braavolabs" },
  deletion: { load: () => import("@/app/[locale]/delete-account/motion/page"), doc: "delete-motion", form: "motion" },
  lifeosDeletion: { load: () => import("@/app/[locale]/delete-account/lifeos/page"), doc: "delete-lifeos", form: "lifeos" },
};
const names = Object.keys(PAGES);
async function render(name: string): Promise<Record<Locale, string>> {
  const page = (await PAGES[name].load()) as PageModule;
  const out = {} as Record<Locale, string>;
  for (const locale of SUPPORTED_LOCALES) {
    out[locale] = renderToStaticMarkup(
      <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]} timeZone="Europe/Istanbul">{await page.default({ params: Promise.resolve({ locale }) })}</NextIntlClientProvider>,
    );
  }
  return out;
}
/** The first date on the page, under the heading; the "what changed" box and the earlier terms come after it. */
const dated = async (doc: LegalDocKey) => (await import("@/lib/legal-text")).lastUpdated(doc);

const MOCKED = ["@/data/privacy-notice-switch", "@/data/mail-provider-switch", "@/data/legal-recipients", "@/data/legal-places", "@/data/legal-steps", "@/data/terms-starts"];
function theDay() {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(`${DAY}T12:00:00Z`) });
  const every = <T,>(list: readonly string[], value: T) => Object.fromEntries(list.map((name) => [name, value]));
  vi.doMock("@/data/privacy-notice-switch", () => ({ PRIVACY_NOTICE_LIVE: true, NEXT_NOTICE_VERSION: DAY }));
  vi.doMock("@/data/mail-provider-switch", () => ({ MAIL_PROVIDER: "google" }));
  vi.doMock("@/data/legal-recipients", () => ({
    LEGAL_COMPANY_CHOICES, LEGAL_COMPANY_NAMES, LEGAL_COMPANIES: every(LEGAL_COMPANY_NAMES, "ireland"), LEGAL_RECIPIENT_NAMES, LEGAL_RECIPIENTS: every(LEGAL_RECIPIENT_NAMES, DAY),
  }));
  vi.doMock("@/data/legal-places", () => ({ LEGAL_PLACES: { line1: PLACE } }));
  vi.doMock("@/data/legal-steps", () => ({ LEGAL_STEP_AFTER, LEGAL_STEP_NAMES, LEGAL_STEP_PARTS: partsOf({}), LEGAL_STEPS: every(LEGAL_STEP_NAMES, null), LEGAL_TEXT_DAY: DAY }));
  vi.doMock("@/data/terms-starts", () => ({ TERMS_NOTICE_DAYS, TERMS_STARTS: [{ day: DAY, told: DAY, from: "2099-02-10" }] }));
}
afterEach(() => {
  for (const name of MOCKED) vi.doUnmock(name);
  vi.resetModules();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("the facts of the repository", () => {
  const nothing = {
    version: NEXT_NOTICE_VERSION, first: LEGAL_TEXT_DAY, line: LEGAL_PLACES.line1,
    days: [...Object.values(LEGAL_RECIPIENTS), ...Object.values(LEGAL_COMPANIES), ...Object.values(LEGAL_STEPS)].filter((value) => value !== null), starts: TERMS_STARTS,
  };

  it("are all empty, or complete and right; with the switch on only the second", () => {
    const empty = { version: null, first: null, line: null, days: [], starts: [] };
    if (!PRIVACY_NOTICE_LIVE && nothing.version === null) expect(nothing).toEqual(empty);
    else expect(legalDayProblems()).toEqual([]);
  });

  it("the sender of mail is one of the two", () => {
    expect(Object.keys(MAIL_SENDER_NAMES)).toContain(MAIL_PROVIDER);
  });

  it.each(names)("the page %s is made with them in every language, form closed and open", async (name) => {
    for (const open of ["0", "1"]) {
      vi.resetModules();
      vi.stubEnv("LEADS_ENABLED", open);
      const html = await render(name);
      const { doc, form } = PAGES[name];
      for (const locale of SUPPORTED_LOCALES) {
        expect(html[locale], locale).toContain("<h1");
        if (doc) expect(html[locale].split("<aside")[0], locale).toContain(await dated(doc));
        if (form) expect(html[locale].includes(`data-product="${form}"`), locale).toBe(open === "1");
      }
    }
  }, 120_000);
});

describe("the day: the next texts on, mail sent by Google", () => {
  it("nothing is missing", async () => {
    theDay();
    expect((await import("@/lib/legal-text")).legalDayProblems()).toEqual([]);
  });

  it.each(names)("the page %s has the day, the place and no word of the other sender, in every language", async (name) => {
    vi.stubEnv("LEADS_ENABLED", "1");
    theDay();
    const html = await render(name);
    const { doc, form } = PAGES[name];
    for (const locale of SUPPORTED_LOCALES) {
      if (doc) expect(html[locale].split("<aside")[0], locale).toContain(await dated(doc));
      if (doc !== "delete-lifeos") expect(html[locale], locale).toContain(DAY);
      if (!form) expect(html[locale], locale).toContain(PLACE[locale]);
      // The earlier terms stay word for word until the new ones apply, so they are not looked at here.
      expect(html[locale].replace(/<details[^>]*data-earlier-terms[\s\S]*<\/details>/, ""), locale).not.toMatch(/SendGrid|Twilio/);
    }
  }, 120_000);

  it.each(names.filter((name) => PAGES[name].form))("%s: the form is there, without the note that its mail exists in two languages only", async (name) => {
    vi.stubEnv("LEADS_ENABLED", "1");
    theDay();
    const html = await render(name);
    for (const locale of SUPPORTED_LOCALES) {
      expect(html[locale], locale).toContain(`data-product="${PAGES[name].form}"`);
      expect(html[locale], locale).not.toContain("data-account-deletion-lang-notice");
    }
  }, 60_000);
});
