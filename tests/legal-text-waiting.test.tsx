// @vitest-environment node
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import source from "@/data/legal-text.json";
import { LEGAL_STEP_AFTER, type LegalStep } from "@/data/legal-steps";
import { SUPPORTED_LOCALES, type Locale } from "@/i18n/locales";
import en from "../messages/en.json";
import tr from "../messages/tr.json";
import { nextTextsOn, nextTextsReset } from "./helpers/next-texts-on";

const MESSAGES: Record<string, typeof en> = Object.fromEntries(SUPPORTED_LOCALES.map((locale) => [locale, locale === "tr" ? (tr as typeof en) : en]));
vi.mock("next-intl/server", async () => {
  const { createTranslator } = await import("next-intl");
  return {
    setRequestLocale: vi.fn(),
    getTranslations: async ({ locale, namespace }: { locale: Locale; namespace: never }) => createTranslator({ locale, namespace, messages: MESSAGES[locale] }),
  };
});
vi.mock("@/i18n/navigation", () => ({ Link: "a" }));

/** Texts that wait for their own day: on no page before it, on their page from it. */
type Texts = Record<Locale, string>;
const parts = source.paragraphs;
const PAGES = {
  terms: () => import("@/app/[locale]/terms/page"),
  motion: () => import("@/app/[locale]/privacy/motion/page"),
  deletion: () => import("@/app/[locale]/delete-account/motion/page"),
};
const WAITING: { name: string; page: keyof typeof PAGES; step?: LegalStep; text: Texts }[] = [
  { name: "camera", page: "motion", step: "recording", text: parts["motion.recording"][1].text as Texts },
  { name: "subscription", page: "terms", text: parts["terms.trial"][0].text as Texts },
  { name: "email copy", page: "deletion", step: "approvalCopy", text: parts["deletion.data"][3].text as Texts },
  { name: "daily counter", page: "deletion", step: "approvalRecords", text: parts["deletion.data"][1].text as Texts },
];
const plain = (html: string) => html.replace(/&#x27;/g, "'").replace(/&quot;/g, "\"").replace(/&amp;/g, "&");

async function page(name: keyof typeof PAGES, locale: Locale) {
  const Page = (await PAGES[name]()).default;
  const element = await Page({ params: Promise.resolve({ locale }) });
  return plain(renderToStaticMarkup(<NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>{element}</NextIntlClientProvider>));
}

/** The next texts on, with a day for the named step and for the steps it builds on. */
function on(step?: LegalStep) {
  const days: LegalStep[] = [];
  for (let name = step; name; name = LEGAL_STEP_AFTER[name]) days.push(name);
  nextTextsOn(days);
}

afterEach(() => nextTextsReset());

describe.each(WAITING)("$name", ({ page: name, step, text }) => {
  it("is not on the published page", async () => {
    vi.resetModules();
    // The published text, whichever text is on today.
    vi.doMock("@/data/privacy-notice-switch", () => ({ PRIVACY_NOTICE_LIVE: false, NEXT_NOTICE_VERSION: null }));
    for (const locale of SUPPORTED_LOCALES) expect(await page(name, locale), locale).not.toContain(text[locale]);
  }, 60_000);

  // Only a text that waits for a named step has a day to be before.
  if (step) it("is not on the next page before its day", async () => {
    on();
    for (const locale of SUPPORTED_LOCALES) expect(await page(name, locale), locale).not.toContain(text[locale]);
  }, 60_000);

  it("is on the page from its day", async () => {
    on(step);
    for (const locale of SUPPORTED_LOCALES) expect(await page(name, locale), locale).toContain(text[locale]);
  }, 60_000);
});
