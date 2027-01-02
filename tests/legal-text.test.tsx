import "./helpers/host-before";
import "./helpers/sender-sendgrid";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { ReactElement } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { DATA_RIGHTS_COPY } from "@/data/privacy-copy";
import { PRIVACY_PERIODS } from "@/data/privacy-facts";
import { PRIVACY_NOTICE } from "@/data/privacy-notice";
import { LEGAL_VERSIONS, type LegalDocKey } from "@/data/legal-versions";
import { LEGAL_COMPANY_CHOICES, LEGAL_COMPANY_NAMES, LEGAL_RECIPIENT_NAMES, type LegalCompanies, type LegalRecipients } from "@/data/legal-recipients";
import { LEGAL_STEP_AFTER, LEGAL_STEP_NAMES, LEGAL_STEP_PARTS, type LegalStep, type LegalSteps } from "@/data/legal-steps";
import inForce from "@/data/terms-in-force.json";
import { TERMS_NOTICE_DAYS, type TermsStart } from "@/data/terms-starts";
import { localeAlternates, localePath, SUPPORTED_LOCALES, type Locale } from "@/i18n/locales";
import { SESSION_STORAGE_KEY, UTM_STORAGE_KEY } from "@/lib/analytics/client";
import { joinSentences } from "@/lib/all-languages";
import { LEGAL_TEXT, LEGAL_WORDING, legalDayProblems, legalTextProblems, reworded, type LegalPage, type LegalText, type ParagraphId } from "@/lib/legal-text";
import { keepDates } from "@/lib/locale-format";
import { text as publishedText } from "@/lib/localized";
import { CHOICE_COOKIES, CHOICE_PATH, CHOICE_SECONDS, PURPOSES } from "@/lib/measurement-choice";
import { noticeParagraph, noticeText, OPENING_KEYS } from "@/lib/privacy-notice";
import { THEME_STORAGE_KEY } from "@/lib/theme";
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
 * YL-025, YL-045, YL-053: the next legal texts behind one switch.
 *  off   the pages are, byte for byte, the pages without the modules of the next texts;
 *  on    every language has the whole text, and what the text says is what the code does;
 *  steps a paragraph with a day of its own stays out until that day is written down.
 * The days, and the text in the place, are made up. Both states are set here, so the result does not change when the real facts
 * are filled in; the real ones, whichever they are, and the sender Google are in release-day.test.tsx.
 */
const FIRST = "2099-01-05";
const LATER = "2099-02-05";
const TODAY = "2099-02-10";
/** More than thirty days after each of the two. */
const FROM: Record<string, string> = { [FIRST]: "2099-02-05", [LATER]: "2099-03-08" };
const root = path.resolve(import.meta.dirname, "..");
const read = (rel: string) => readFileSync(path.join(root, rel), "utf8");
const each = (make: (locale: Locale) => string) =>
  Object.fromEntries(SUPPORTED_LOCALES.map((locale) => [locale, make(locale)])) as Record<Locale, string>;
const MESSAGES = Object.fromEntries(SUPPORTED_LOCALES.map((locale) => [locale, JSON.parse(read(`messages/${locale}.json`))]));
const PLACE = each((locale) => `Made-up place ${locale.replace(/[^A-Za-z]/g, "")}`);
const RECIPIENTS = Object.fromEntries(LEGAL_RECIPIENT_NAMES.map((name) => [name, FIRST])) as LegalRecipients;
const COMPANIES: LegalCompanies = { mailSender: "usa", mailbox: "ireland" };
const NO_STEPS = Object.fromEntries(LEGAL_STEP_NAMES.map((name) => [name, null])) as LegalSteps;
/** A first day for every significant change of the terms. */
const startsOf = (steps: LegalSteps): TermsStart[] => {
  const days = LEGAL_TEXT.notes.filter(({ terms }) => terms === "wait").map(({ step }) => (step ? steps[step] : FIRST));
  return [...new Set(days)].filter((day): day is string => day !== null && day in FROM).sort().map((day) => ({ day, told: day, from: FROM[day] }));
};
const ALL_STEPS = Object.fromEntries(LEGAL_STEP_NAMES.map((name) => [name, FIRST])) as LegalSteps;
/** The steps this one builds on. */
const before = (step: LegalStep): LegalStep[] => {
  const earlier = LEGAL_STEP_AFTER[step];
  return earlier ? [...before(earlier), earlier] : [];
};
/** One step from `LATER`, those it builds on from the first day. */
const only = (step: LegalStep): LegalSteps => ({ ...NO_STEPS, ...Object.fromEntries(before(step).map((name) => [name, FIRST])), [step]: LATER });

type Page = (props: { params: Promise<{ locale: string }> }) => Promise<ReactElement>;
type PageModule = { default: Page; generateMetadata: (props: { params: Promise<{ locale: string }> }) => Promise<unknown> };
const PAGES = {
  privacy: () => import("@/app/[locale]/privacy/page"),
  terms: () => import("@/app/[locale]/terms/page"),
  motion: () => import("@/app/[locale]/privacy/motion/page"),
  lifeos: () => import("@/app/[locale]/privacy/lifeos/page"),
  braavolabs: () => import("@/app/[locale]/privacy/braavolabs/page"),
  deletion: () => import("@/app/[locale]/delete-account/motion/page"),
  burunfarki: () => import("@/app/[locale]/privacy/burunfarki/page"),
  lifeosDeletion: () => import("@/app/[locale]/delete-account/lifeos/page"),
  support: () => import("@/app/[locale]/support/page"),
};
type PageName = keyof typeof PAGES;
const NAMES = Object.keys(PAGES) as PageName[];
const PINNED: PageName[] = ["terms", "motion", "lifeos", "braavolabs", "deletion"];
/** The page of a paragraph is the first part of its id. */
const pageOf = (id: string) => id.split(".")[0] as PageName;
/** The paragraphs as they follow each other on each page. Three of the app privacy page stand on the deletion page as well. */
const ORDER: Record<string, ParagraphId[]> = {
  terms: [
    "terms.age", "terms.subscriptions", "terms.motion", "terms.trial", "terms.closing", "terms.law",
  ],
  "privacy/motion": [
    "motion.providers", "motion.scope", "motion.ageRange", "motion.protectionPurpose", "motion.approvalPurpose", "motion.logs", "motion.purchases", "motion.storeNotices",
    "motion.recording", "motion.backups", "motion.teens", "motion.minorPurchases", "motion.approval", "motion.approvalCopy", "motion.subscriptionStays",
    "motion.receipt", "motion.session", "motion.backupPeriod", "motion.unapproved", "motion.lastUse", "motion.approvalMailDays",
    "motion.requestCounter", "motion.approvalCopyPeriod",
    "motion.support", "motion.trialRecord", "motion.processorDatabase", "motion.processorAccountMail", "motion.processorApprovalMail",
    "motion.processorHost", "motion.stores", "motion.webForm", "motion.providers",
  ],
  "privacy/lifeos": [
    "lifeos.support", "lifeos.ageTitle", "lifeos.age",
  ],
  "privacy/braavolabs": [
    "braavolabs.ageTitle", "braavolabs.age",
  ],
  "delete-account/motion": [
    "motion.webForm", "deletion.inApp", "deletion.data", "motion.backups", "motion.receipt", "motion.support",
  ],
};
const DOC: Partial<Record<PageName, LegalDocKey>> = {
  terms: "terms", motion: "privacy-motion", lifeos: "privacy-lifeos", braavolabs: "privacy-braavolabs", deletion: "delete-motion",
};
/** The pages whose published words are looked up in `legal-wording.json`. */
const WORDED: Partial<Record<PageName, LegalPage>> = { ...DOC, privacy: "privacy", lifeosDeletion: "delete-lifeos" };

const MOCKED = ["@/data/privacy-notice-switch", "@/data/legal-recipients", "@/data/legal-places", "@/data/legal-steps", "@/data/privacy-notice", "@/data/terms-starts", "@/data/legal-versions", "@/lib/legal-text"];
async function render(names: readonly PageName[] = NAMES) {
  const pages = {} as Record<PageName, Record<string, string>>;
  for (const name of names) {
    const page = (await PAGES[name]()) as unknown as PageModule;
    pages[name] = {};
    for (const locale of SUPPORTED_LOCALES) {
      const element = await page.default({ params: Promise.resolve({ locale }) });
      const html = renderToStaticMarkup(<NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>{element}</NextIntlClientProvider>);
      pages[name][locale] = html + JSON.stringify(await page.generateMetadata({ params: Promise.resolve({ locale }) }));
    }
  }
  return pages;
}
/**
 * Each module is mocked once here, also with the switch off (`live`): two `vi.doMock` of one module before the next import are
 * worked through at the same time, and the slower one stays.
 */
function switchOn(steps: LegalSteps, version: string | null = FIRST, places: { line1: Record<Locale, string> | null } = { line1: PLACE }, starts = startsOf(steps), live = true, recipients = RECIPIENTS, companies: LegalCompanies = COMPANIES, stepParts = partsOf(steps)) {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(`${TODAY}T12:00:00Z`) });
  vi.doMock("@/data/privacy-notice-switch", () => ({ PRIVACY_NOTICE_LIVE: live, NEXT_NOTICE_VERSION: version }));
  vi.doMock("@/data/legal-recipients", () => ({ LEGAL_COMPANY_CHOICES, LEGAL_COMPANY_NAMES, LEGAL_COMPANIES: companies, LEGAL_RECIPIENT_NAMES, LEGAL_RECIPIENTS: recipients }));
  vi.doMock("@/data/legal-places", () => ({ LEGAL_PLACES: places }));
  vi.doMock("@/data/legal-steps", () => ({ LEGAL_STEP_AFTER, LEGAL_STEP_NAMES, LEGAL_STEP_PARTS: stepParts, LEGAL_STEPS: steps, LEGAL_TEXT_DAY: FIRST }));
  vi.doMock("@/data/terms-starts", () => ({ TERMS_NOTICE_DAYS, TERMS_STARTS: starts }));
}
/** The switch off, whatever it is today. The other facts stay the real ones: with the switch off they must not show. */
function switchOff() {
  vi.resetModules();
  vi.doMock("@/data/privacy-notice-switch", () => ({ PRIVACY_NOTICE_LIVE: false, NEXT_NOTICE_VERSION: null }));
}
afterEach(() => {
  for (const name of MOCKED) vi.doUnmock(name);
  vi.resetModules();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const escaped = (value: string) => renderToStaticMarkup(<>{value}</>);
/** The name of the shared account in a text that is shown after that step. */
const renamed = (locale: Locale, value: string) =>
  LEGAL_TEXT.accountName.rules[locale].reduce(
    (text, [pattern, name]) => text.replace(new RegExp(pattern, "g"), name),
    value.replaceAll(LEGAL_TEXT.accountName.subject[0], LEGAL_TEXT.accountName.subject[1]),
  );
const parts = Object.entries(LEGAL_TEXT.paragraphs).flatMap(([id, list]) => list.map((part) => ({ id: id as ParagraphId, ...part })));
/** Whether a part is shown while exactly these steps have their day. */
const shows = ({ when, any, unless, none }: Pick<(typeof parts)[number], "when" | "any" | "unless" | "none">, steps: readonly LegalStep[]) =>
  (!when || when.every((one) => steps.includes(one))) && (!any || any.some((one) => steps.includes(one))) &&!unless?.every((one) => steps.includes(one)) && !none?.some((one) => steps.includes(one));
/** A text with the company of the tests in it. */
const filled = (text: Record<Locale, string>) => each((locale) => text[locale].replace("{mailboxCompany}", PRIVACY_NOTICE!.companies.mailbox[COMPANIES.mailbox!][locale]));
const withText = parts.flatMap((part) => (part.text ? [{ ...part, text: filled(part.text) }] : []));
/**
 * Whether a part stands on the page. A later text can hold the whole of the one it replaces ("For Motion apps: ..."): the replaced
 * one must not stand anywhere else.
 */
const stands = (html: string, { id, text, ...part }: (typeof withText)[number], steps: readonly LegalStep[], locale: Locale, name: (value: string) => string) => {
  const own = name(text[locale]);
  const later = shows(part, steps) ? [] : withText.filter((one) => one.id === id && one.text !== text && shows(one, steps)).map((one) => name(one.text[locale]));
  return later.filter((one) => one.includes(own)).reduce((left, one) => left.replaceAll(one, ""), html).includes(own);
};

describe("off", () => {
  it.each([["closed", "0"], ["open", "1"]])("every page is the page without the next texts, form %s", async (_name, open) => {
    vi.stubEnv("LEADS_ENABLED", open);
    switchOff();
    const now = await render();
    vi.resetModules();
    vi.doMock("@/data/privacy-notice", async (original) => ({ ...(await original<object>()), PRIVACY_NOTICE: null }));
    vi.doMock("@/lib/legal-text", () => ({
      accountName: (_locale: string, published: string) => published,
      accountSubject: (published: string) => published,
      legalPage: () => ({ text: publishedText, nextText: (_id: string, _locale: string, published: string) => published, addedText: () => null }),
      showsNext: () => false,
      termsStart: () => null,
      legalDoc: (doc: LegalDocKey) => LEGAL_VERSIONS[doc],
      lastUpdated: (doc: LegalDocKey) => LEGAL_VERSIONS[doc].current.date,
    }));
    const without = await render();
    for (const name of NAMES) for (const locale of SUPPORTED_LOCALES) expect(now[name][locale] === without[name][locale], `${name} ${locale}`).toBe(true);
  }, 120_000);

  /**
   * The words of the published pages, per language, pinned by hash as those of /privacy are (privacy-page-frozen.test.tsx).
   * They are legal text: change a hash only together with a version of the page in legal-versions.ts. Only for such a
   * renewal: delete the fixture, then run once with WRITE_LEGAL_FIXTURE=1.
   */
  it("the words of the published pages are the pinned ones", async () => {
    // The hash also holds the page's own addresses, and these moved with YL-LANG while no word did. So they are put back to
    // the ones of the day the words were pinned (Turkish without a language, English under /en); the hashes stay untouched.
    const former = (locale: string, page: string) => (locale === "tr" ? page : `/${locale}${page}`);
    const pinnedAddresses = (html: string, locale: Locale) => {
      const page = /"alternates":\{"canonical":"(?:\/tr|\/(?!en\/)[a-z]{2}(?:-[A-Za-z0-9]+)?(?=\/))?(\/[a-z/-]+)"/.exec(html)![1];
      const now = `"alternates":${JSON.stringify({ canonical: localePath(locale, page), languages: localeAlternates(page) })}`;
      expect(html.split(now), `${locale}${page}`).toHaveLength(2);
      const languages = { ...Object.fromEntries(SUPPORTED_LOCALES.map((l) => [l, former(l, page)])), "x-default": page };
      return html.replace(now, `"alternates":${JSON.stringify({ canonical: former(locale, page), languages })}`);
    };
    const fixture = path.join(root, "tests/fixtures/legal-pages-text.json");
    switchOff();
    const now = await render(PINNED);
    const seen = Object.fromEntries(PINNED.map((name) => [name, Object.fromEntries(SUPPORTED_LOCALES.map((locale) => [
      locale,
      createHash("sha256").update(pinnedAddresses(now[name][locale], locale).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()).digest("hex"),
    ]))]));
    if (process.env.WRITE_LEGAL_FIXTURE === "1" && !existsSync(fixture)) writeFileSync(fixture, `${JSON.stringify(seen, null, 2)}\n`);
    expect(seen).toEqual(JSON.parse(readFileSync(fixture, "utf8")));
  }, 60_000);

  it("days and places alone show nothing", async () => {
    switchOff();
    const now = await render(["terms", "motion", "braavolabs"]);
    vi.useRealTimers();
    switchOn(ALL_STEPS, FIRST, { line1: PLACE }, startsOf(ALL_STEPS), false);
    expect(await render(["terms", "motion", "braavolabs"])).toEqual(now);
  }, 60_000);
});

describe("the opening", () => {
  it.each([["off", "", false], ["on", "1", true]])("%s: the notice names what it keeps in the tab only then", async (_name, flag, shown) => {
    vi.stubEnv("NEXT_PUBLIC_W8_EXPERIENCE", flag);
    switchOn(NO_STEPS);
    const { privacy } = await render(["privacy"]);
    for (const locale of SUPPORTED_LOCALES) for (const key of OPENING_KEYS) expect(privacy[locale].includes(key), locale).toBe(shown);
  }, 60_000);

  it("on, and the notice without its paragraph: no page", async () => {
    vi.stubEnv("NEXT_PUBLIC_W8_EXPERIENCE", "1");
    switchOn(NO_STEPS);
    const sections = PRIVACY_NOTICE!.sections.map((one) => ({ ...one, paragraphs: one.paragraphs.filter(({ when }) => when !== "openingOn") }));
    vi.doMock("@/data/privacy-notice", async (original) => ({ ...(await original<object>()), PRIVACY_NOTICE: { ...PRIVACY_NOTICE!, version: FIRST, sections } }));
    await expect(render(["privacy"])).rejects.toThrow(/the opening is on/);
  }, 60_000);
});

describe("the texts, whether they are shown or not", () => {
  const change = (make: (legal: LegalText) => void) => {
    const legal = structuredClone(LEGAL_TEXT);
    make(legal);
    return legalTextProblems(legal);
  };

  it("are whole and the same in all languages, and every step is used", () => {
    expect(legalTextProblems()).toEqual([]);
  });

  it.each([
    ["a missing language", (l: LegalText) => { delete (l.paragraphs["terms.law"][0].text as Partial<Record<Locale, string>>).pl; }, "terms.law 0 pl: missing"],
    ["another number", (l: LegalText) => { const t = l.paragraphs["terms.trial"][0].text!; t.de = t.de.replace("14", "15"); }, "terms.trial 0 de: other numbers than tr"],
    ["an open mark", (l: LegalText) => { l.paragraphs["terms.law"][0].text!.fr += " [Made-up open point.]"; }, "terms.law 0 fr: an open mark"],
    ["a value nobody fills in", (l: LegalText) => { const t = l.paragraphs["terms.law"][0].text!; for (const x of SUPPORTED_LOCALES) t[x] += " {host}"; }, "terms.law 0: a value nobody fills in"],
    ["an unknown step", (l: LegalText) => { l.paragraphs["terms.law"][0].when = ["someday" as LegalStep]; }, "terms.law 0: unknown step someday"],
    ["a paragraph without a text", (l: LegalText) => { l.paragraphs["terms.law"] = []; }, "terms.law: no text"],
    ["a note of the terms that does not say what it is", (l: LegalText) => { delete l.notes[0].terms; }, "note 0: a note of the terms, and no other, says wait or words"],
    ["a change of the terms without its note", (l: LegalText) => { l.notes = l.notes.filter(({ step, docs }) => !(step === "ageLifeos" && docs.includes("terms"))); }, "terms.age: no note of the terms for ageLifeos"],
    ["a first day that a language does not name", (l: LegalText) => { const t = l.termsStart.applies; t.it = t.it.replace("{from}", ""); }, "applies it: other values than tr"],
    ["a step that only a note names", (l: LegalText) => { for (const part of Object.values(l.paragraphs).flat()) { delete part.when; delete part.any; delete part.unless; delete part.none; } }, "receipt: used by no paragraph"],
  ])("refuse %s", (_name, make, problem) => {
    expect(change(make)).toContain(problem);
  });

  it("every paragraph is used, each on its page and in its place", () => {
    for (const [file, ids] of Object.entries(ORDER)) {
      expect([...read(`src/app/[locale]/${file}/page.tsx`).matchAll(/(?:nextText|addedText|added)\("([\w.]+)"/g)].map((match) => match[1]), file).toEqual(ids);
    }
    expect([...new Set(Object.values(ORDER).flat())].sort()).toEqual(Object.keys(LEGAL_TEXT.paragraphs).sort());
  });
});

describe("the day", () => {
  const places = { line1: PLACE };
  const problems = (version: string | null, steps: Partial<LegalSteps> = {}, filled: { line1: Record<Locale, string> | null } = places) =>
    legalDayProblems(version, { ...NO_STEPS, ...steps }, filled, TODAY, startsOf({ ...NO_STEPS, ...steps }), FIRST, RECIPIENTS, COMPANIES, partsOf(steps));

  it("is accepted when it has come and the place is filled", () => {
    expect(problems(FIRST)).toEqual([]);
    expect(problems(FIRST, { receipt: LATER, mailbox: FIRST })).toEqual([]);
    expect(problems(LATER, { mailbox: LATER })).toEqual([]);
  });

  it.each([
    ["no version", null, {}, places, "the version has no day"],
    ["a version that is no day", "2099-02-30", {}, places, "version: not a day: 2099-02-30"],
    ["a version still to come", "2099-02-11", {}, places, "version: still to come: 2099-02-11"],
    ["a step still to come", FIRST, { receipt: "2099-02-11" }, places, "receipt: still to come: 2099-02-11"],
    ["a new sentence in a notice that was already read", FIRST, { mailbox: LATER }, places, `mailbox: the notice needs a version of ${LATER} or later`],
    ["an unfilled line", FIRST, {}, { line1: null }, "line1: empty"],
    ["a place without one language", FIRST, {}, { line1: { ...PLACE, ko: "" } }, "line1 ko: missing"],
  ])("refuses %s", (_name, version, steps, filled, problem) => {
    expect(problems(version, steps, filled)).toEqual([problem]);
  });

  it.each([
    ["no first day of the terms", {}, [], [`terms of ${FIRST}: no first day`]],
    ["thirty days that are not whole", {}, [{ day: FIRST, told: FIRST, from: "2099-02-04" }], [`terms of ${FIRST}: apply from 2099-02-04, less than 30 whole days after ${FIRST}`]],
    ["people told later than planned", {}, [{ day: FIRST, told: "2099-01-20", from: FROM[FIRST] }], [`terms of ${FIRST}: apply from ${FROM[FIRST]}, less than 30 whole days after 2099-01-20`]],
    ["people told before they can read it", {}, [{ day: FIRST, told: "2099-01-04", from: FROM[FIRST] }], [`terms of ${FIRST}: told on 2099-01-04, before they can be read`]],
    ["a first day that is no day", {}, [{ day: FIRST, told: FIRST, from: "2099-02-30" }], [`terms of ${FIRST}: not a day: 2099-02-30`]],
    ["a day of telling that is no day", {}, [{ day: FIRST, told: "", from: FROM[FIRST] }], [`terms of ${FIRST}: not a day: `]],
    ["two first days", {}, [{ day: FIRST, told: FIRST, from: FROM[FIRST] }, { day: FIRST, told: FIRST, from: FROM[FIRST] }], [`terms of ${FIRST}: two first days`, `terms of ${FIRST}: the terms before them do not apply yet`]],
    ["a first day for a change of words", { accountName: "2099-02-06" }, [{ day: FIRST, told: FIRST, from: FROM[FIRST] }, { day: "2099-02-06", told: "2099-02-06", from: "2099-03-20" }], ["terms of 2099-02-06: no significant change on this day"]],
    ["a second significant change without its day", { accountName: FIRST, ageLifeos: LATER }, [{ day: FIRST, told: FIRST, from: FROM[FIRST] }], [`terms of ${LATER}: no first day`]],
    ["a second one before the first applies", { accountName: FIRST, ageLifeos: LATER }, [{ day: FIRST, told: FIRST, from: "2099-02-06" }, { day: LATER, told: LATER, from: FROM[LATER] }], [`terms of ${LATER}: the terms before them do not apply yet`]],
  ])("refuses %s", (_name, steps, starts, expected) => {
    expect(legalDayProblems(FIRST, { ...NO_STEPS, ...steps }, places, TODAY, starts, FIRST, RECIPIENTS, COMPANIES)).toEqual(expected);
  });

  it.each([
    ["is missing", null, "the texts have no first day"],
    ["is after the version of the notice", LATER, `first day: after the version of ${FIRST}`],
    ["is still to come", "2099-02-11", "first day: still to come: 2099-02-11"],
  ])("refuses a first day of the texts that %s", (_name, first, problem) => {
    expect(legalDayProblems(FIRST, NO_STEPS, places, TODAY, startsOf(NO_STEPS), first)).toContain(problem);
  });

  it.each([
    ["is missing", null, "no day"],
    ["is no day", "2099-02-30", "not a day: 2099-02-30"],
    ["is still to come", "2099-02-11", "still to come: 2099-02-11"],
  ])("refuses every recipient whose day %s", async (_name, checked, problem) => {
    for (const name of LEGAL_RECIPIENT_NAMES) {
      expect(legalDayProblems(FIRST, NO_STEPS, places, TODAY, startsOf(NO_STEPS), FIRST, { ...RECIPIENTS, [name]: checked }, COMPANIES)).toEqual([`recipient ${name}: ${problem}`]);
    }
    switchOn(NO_STEPS, FIRST, places, startsOf(NO_STEPS), true, { ...RECIPIENTS, mailbox: checked });
    await expect(render(["lifeos"])).rejects.toThrow(`recipient mailbox: ${problem}`);
  }, 60_000);

  it("a recipient that is left out of the list has no day", () => {
    expect(legalDayProblems(FIRST, NO_STEPS, places, TODAY, startsOf(NO_STEPS), FIRST, {} as LegalRecipients, COMPANIES)).toHaveLength(LEGAL_RECIPIENT_NAMES.length);
  });

  it("has one day for each company that the notice and the app privacy page name as a recipient", () => {
    const said = PRIVACY_NOTICE!.sections.find(({ id }) => id === "recipients")!.paragraphs.map(({ text }) => noticeText(PRIVACY_NOTICE!, text, "en", COMPANIES));
    const companies = said.map((text) => [...text.matchAll(/(?:Company: |the company )([A-Z]\w+)/g)].map((match) => match[1]));
    // The last paragraph speaks of all of them.
    expect(companies.map((names) => names.length > 0)).toEqual(said.map((_text, index) => index < said.length - 1));
    const rows = Object.entries(LEGAL_TEXT.paragraphs).filter(([id]) => id.startsWith("motion.processor") && id !== "motion.providers").map(([, [{ text }]]) => /^[A-Z]\w+/.exec(filled(text!).en)![0]);
    expect(rows).toHaveLength(4);
    expect(new Set([...companies.flat(), ...rows]).size).toBe(LEGAL_RECIPIENT_NAMES.length);
  });

  it.each(LEGAL_COMPANY_NAMES)("refuses the texts while the company %s is not chosen, and names the chosen one in every language", async (name) => {
    for (const open of [null, "somewhere", undefined]) {
      expect(legalDayProblems(FIRST, NO_STEPS, places, TODAY, startsOf(NO_STEPS), FIRST, RECIPIENTS, { ...COMPANIES, [name]: open } as LegalCompanies)).toEqual([`company ${name}: not chosen`]);
    }
    switchOn(NO_STEPS, FIRST, places, startsOf(NO_STEPS), true, RECIPIENTS, { ...COMPANIES, [name]: null });
    await expect(render(["motion"])).rejects.toThrow(`company ${name}: not chosen`);
    await expect(render(["privacy"])).rejects.toThrow(`company ${name}: not chosen`);
    for (const choice of LEGAL_COMPANY_CHOICES) {
      vi.useRealTimers();
      switchOn(NO_STEPS, FIRST, places, startsOf(NO_STEPS), true, RECIPIENTS, { ...COMPANIES, [name]: choice });
      const { privacy, motion } = await render(["privacy", "motion"]);
      const other = LEGAL_COMPANY_CHOICES.find((one) => one !== choice)!;
      for (const locale of SUPPORTED_LOCALES) {
        expect(privacy[locale], locale).toContain(escaped(PRIVACY_NOTICE!.companies[name][choice][locale]));
        expect(privacy[locale], locale).not.toContain(escaped(PRIVACY_NOTICE!.companies[name][other][locale]));
        // The app privacy page names the mailbox, too.
        expect(motion[locale].includes(escaped(PRIVACY_NOTICE!.companies[name][choice][locale])), locale).toBe(name === "mailbox");
        expect(motion[locale], locale).not.toContain(escaped(PRIVACY_NOTICE!.companies[name][other][locale]));
      }
    }
  }, 60_000);

  it("knows which step builds on which", () => {
    expect(LEGAL_STEP_AFTER).toEqual({
      approvalByLink: "approvalRefusal", approvalCleanup: "approvalRecords", approvalRefusal: "approvalRecords", counterCleanup: "approvalRecords",
    });
  });

  it.each(Object.entries(LEGAL_STEP_AFTER) as [LegalStep, LegalStep][])("refuses %s without %s or before it", (step, earlier) => {
    const ready = Object.fromEntries(before(earlier).map((name) => [name, FIRST]));
    expect(problems(FIRST, { ...ready, [step]: LATER })).toContain(`${step}: not before ${earlier}; give ${earlier} the same day or an earlier one`);
    expect(problems(FIRST, { ...ready, [earlier]: LATER, [step]: "2099-02-04" })).toEqual([`${step}: not before ${earlier}; give ${earlier} the same day or an earlier one`]);
    expect(problems(FIRST, { ...ready, [earlier]: LATER, [step]: LATER })).toEqual([]);
  });

  it("has a part for each thing that the texts of a step tell of", () => {
    expect(Object.fromEntries(Object.entries(LEGAL_STEP_PARTS).map(([step, days]) => [step, Object.keys(days)]))).toEqual({ approvalRecords: ["approvalAnswers", "daysOfUse"] });
  });

  // [the step, its parts `approvalAnswers` and `daysOfUse`, what is wrong]
  const EARLY = "2099-01-02";
  it.each<[string | null, string | null, string | null, string[]]>([
    [null, null, null, []],
    [LATER, LATER, LATER, []],
    // So before the first day of the texts, on one day or on two: the texts tell of it from their first day.
    [FIRST, EARLY, EARLY, []],
    [FIRST, EARLY, FIRST, []],
    [null, EARLY, EARLY, [`approvalRecords: no day, but its parts are so from ${FIRST}`]],
    [LATER, EARLY, EARLY, [`approvalRecords: ${LATER}, but its parts are so from ${FIRST}`]],
    [FIRST, null, null, [`approvalRecords: ${FIRST}, but its parts are so from no day`]],
    [FIRST, LATER, LATER, [`approvalRecords: ${FIRST}, but its parts are so from ${LATER}`]],
    [null, null, FIRST, [`approvalRecords: one day for all its parts: approvalAnswers no day, daysOfUse ${FIRST}`]],
    [LATER, LATER, FIRST, [`approvalRecords: one day for all its parts: approvalAnswers ${LATER}, daysOfUse ${FIRST}`]],
    [FIRST, FIRST, "2099-02-30", ["approvalRecords daysOfUse: not a day: 2099-02-30"]],
    [FIRST, "2099-02-11", FIRST, ["approvalRecords approvalAnswers: still to come: 2099-02-11"]],
  ])("the step %s with the parts %s and %s", (approvalRecords, approvalAnswers, daysOfUse, expected) => {
    const steps = { ...NO_STEPS, approvalRecords };
    expect(legalDayProblems(FIRST, steps, places, TODAY, startsOf(steps), FIRST, RECIPIENTS, COMPANIES, { approvalRecords: { approvalAnswers, daysOfUse } })).toEqual(expected);
  });

  it("a part without the step stops the page", async () => {
    switchOn(NO_STEPS, FIRST, places, startsOf(NO_STEPS), true, RECIPIENTS, COMPANIES, { approvalRecords: { approvalAnswers: FIRST, daysOfUse: FIRST } });
    await expect(render(["motion"])).rejects.toThrow(`approvalRecords: no day, but its parts are so from ${FIRST}`);
  }, 60_000);

  it("accepts the ages without the new name of the account, before it and after it", () => {
    for (const step of ["ageBraavolabs", "ageLifeos"] as const) {
      for (const accountName of [null, FIRST, LATER]) for (const day of [FIRST, LATER]) expect(problems(FIRST, { accountName, [step]: day }), `${step} ${day} ${accountName}`).toEqual([]);
    }
  });

  it("a page changed later by itself is not older than the texts", async () => {
    switchOn(NO_STEPS);
    vi.doMock("@/data/legal-versions", () => ({ LEGAL_VERSIONS: { ...LEGAL_VERSIONS, terms: { ...LEGAL_VERSIONS.terms, current: { ...LEGAL_VERSIONS.terms.current, afterTexts: true } } } }));
    await expect(render(["terms"])).rejects.toThrow(/terms: the version of \S+ is before the first day/);
  }, 60_000);

  it("a later version of the notice moves no other page and not the first day of the terms", async () => {
    switchOn(NO_STEPS);
    const before = await render(["terms", "motion"]);
    vi.useRealTimers();
    switchOn({ ...NO_STEPS, mailbox: LATER }, LATER);
    const now = await render(["terms", "motion", "privacy"]);
    expect(now.terms).toEqual(before.terms);
    for (const locale of SUPPORTED_LOCALES) {
      expect(now.privacy[locale]).toContain(LATER);
      for (const day of [FIRST, LATER]) expect(now.motion[locale], `${locale} ${day}`).toContain(day);
    }
  }, 60_000);

  it("the terms stop the build without their first day", async () => {
    switchOn(NO_STEPS, FIRST, places, []);
    await expect(render(["terms"])).rejects.toThrow(/no first day/);
  }, 60_000);

  it("waits as long as section 13 of the terms promises", () => {
    expect(read("src/app/[locale]/terms/page.tsx")).toContain(`in the app and/or by email at least ${TERMS_NOTICE_DAYS} days before they take effect`);
  });

  it("refuses a first day that is not after the published versions", () => {
    const { date } = LEGAL_VERSIONS.terms.current;
    expect(legalDayProblems(date, NO_STEPS, places, TODAY, [], date)).toContain(`first day: not after ${date}, the version of terms`);
  });

  it.each(NAMES.filter((name) => !["support", "privacy", "burunfarki"].includes(name)))("the page %s stops the build when a line is not filled", async (name) => {
    switchOn(NO_STEPS, FIRST, { line1: null });
    await expect(render([name])).rejects.toThrow(/not ready/);
  }, 60_000);
});

/** The terms that are in force until the new ones apply, at the end of the page. */
const EARLIER = /<details[^>]*data-earlier-terms[\s\S]*<\/details>/;
const words = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const start = (name: "applies" | "earlier", locale: Locale, from: string) => escaped(keepDates(LEGAL_TEXT.termsStart[name][locale].replace("{from}", from), locale));

describe("the terms until the new ones apply", () => {
  it("the page says from when they apply, and holds the published terms word for word", async () => {
    switchOff();
    const before = (await render(["terms"])).terms;
    switchOn(NO_STEPS);
    const { terms } = await render(["terms"]);
    for (const locale of SUPPORTED_LOCALES) {
      const published = words(before[locale].slice(before[locale].indexOf("</time></div>")).split("</section></div>")[0]);
      expect(before[locale]).not.toContain("<aside");
      expect(published.length).toBeGreaterThan(2000);
      const earlier = EARLIER.exec(terms[locale])![0];
      expect(words(earlier), locale).toBe(`${words(start("earlier", locale, FROM[FIRST]))} ${published}`);
      expect(terms[locale].indexOf(start("applies", locale, FROM[FIRST]))).toBeGreaterThan(0);
      expect(terms[locale].split("data-motion-terms").length, "one marked paragraph").toBe(2);
    }
  }, 60_000);

  it("a later significant change keeps the terms of the day before", async () => {
    switchOn({ ...NO_STEPS, accountName: FIRST, ageLifeos: LATER }, FIRST, { line1: PLACE }, [FIRST, LATER].map((day) => ({ day, told: day, from: FROM[day] })));
    const { terms } = await render(["terms"]);
    for (const locale of SUPPORTED_LOCALES) {
      const earlier = EARLIER.exec(terms[locale])![0];
      const now = terms[locale].replace(EARLIER, "");
      const age = escaped(LEGAL_TEXT.paragraphs["terms.age"][0].text![locale]);
      expect(now).toContain(start("applies", locale, FROM[LATER]));
      expect([now.includes(age), earlier.includes(age)]).toEqual([true, false]);
      for (const id of ["terms.closing", "terms.motion"] as const) {
        const text = escaped(renamed(locale, LEGAL_TEXT.paragraphs[id][0].text![locale]));
        expect([now.includes(text), earlier.includes(text)], `${id} ${locale}`).toEqual([true, true]);
      }
    }
  }, 60_000);
});

describe("the list of versions", () => {
  const noted = (step?: LegalStep) => LEGAL_TEXT.notes.filter((note) => note.docs.includes("terms") && note.step === step).map(({ text }) => text);

  it("until the new terms apply, the box names all that differs from the terms in force, whatever step comes in between", async () => {
    const between = "2099-01-20";
    expect(FIRST < between && between < FROM[FIRST]).toBe(true);
    // The refusal builds on the records, which the terms do not name.
    switchOn({ ...NO_STEPS, accountName: between, approvalRecords: between, approvalRefusal: "2099-01-25" }, "2099-01-25", { line1: PLACE }, startsOf(NO_STEPS));
    const { legalDoc } = await import("@/lib/legal-text");
    const { current, archive } = legalDoc("terms");
    expect(current.date).toBe("2099-01-25");
    expect(current.changes.map(({ all }) => all)).toEqual([...noted("approvalRefusal"), ...noted("accountName"), ...noted()]);
    expect(archive.map(({ date }) => date)).toEqual([between, FIRST, "2026-10-30"]);
    // The other pages have no first day.
    expect(legalDoc("privacy-motion").current.changes).toHaveLength(LEGAL_TEXT.notes.filter(({ docs, step }) => docs.includes("privacy-motion") && step === "approvalRefusal").length);
    const { terms } = await render(["terms"]);
    for (const locale of SUPPORTED_LOCALES) {
      const box = /<aside[\s\S]*?(?=<details)/.exec(terms[locale])![0];
      for (const text of [...noted(), ...noted("accountName"), ...noted("approvalRefusal")]) expect(box, locale).toContain(escaped(text[locale]));
    }
  }, 60_000);

  it.each([["on the day they apply", FROM[FIRST]], ["after it", "2099-02-06"]])("a step %s has the box for itself", async (_name, day) => {
    switchOn({ ...NO_STEPS, accountName: day }, FIRST, { line1: PLACE }, startsOf(NO_STEPS));
    const { legalDoc } = await import("@/lib/legal-text");
    expect(legalDoc("terms").current).toEqual({ date: day, changes: noted("accountName").map((all) => ({ tr: all.tr, en: all.en, all })) });
  });

  it("a second waiting change: the box goes back to its own day, not to the first one", async () => {
    const steps = { ...NO_STEPS, accountName: FIRST, ageLifeos: LATER, approvalRecords: FIRST, approvalRefusal: "2099-02-08" };
    switchOn(steps, "2099-02-08");
    const { legalDoc } = await import("@/lib/legal-text");
    const { current, archive } = legalDoc("terms");
    expect(current.date).toBe("2099-02-08");
    expect(current.changes.map(({ all }) => all)).toEqual([...noted("approvalRefusal"), ...noted("ageLifeos")]);
    expect(archive.map(({ date }) => date)).toEqual([LATER, FIRST, "2026-10-30"]);
  });

  it("the terms changed by themselves while new ones wait: the box names that and what waits", async () => {
    const own = { date: "2099-01-20", afterTexts: true, changes: [{ tr: "Yeni", en: "New" }] };
    switchOn(NO_STEPS);
    vi.doMock("@/data/legal-versions", () => ({ LEGAL_VERSIONS: { ...LEGAL_VERSIONS, terms: { ...LEGAL_VERSIONS.terms, current: own } } }));
    const { legalDoc } = await import("@/lib/legal-text");
    expect(legalDoc("terms").current).toEqual({ date: own.date, changes: [...own.changes, ...noted().map((all) => ({ tr: all.tr, en: all.en, all }))] });
  });

  it("the page that shows the address and tax data says so, and the published one says nothing", async () => {
    const said = LEGAL_TEXT.notes.filter(({ text }) => text.en.includes("business address and tax details"));
    expect(said).toHaveLength(1);
    const names = (Object.entries(DOC) as [PageName, LegalDocKey][]).filter(([, doc]) => said[0].docs.includes(doc)).map(([name]) => name);
    switchOn(NO_STEPS);
    const now = await render([...names, "deletion"]);
    for (const locale of SUPPORTED_LOCALES) {
      for (const name of names) expect([now[name][locale].includes(PLACE[locale]), now[name][locale].includes(escaped(said[0].text[locale]))], `${name} ${locale}`).toEqual([true, true]);
      expect(now.deletion[locale]).not.toContain(PLACE[locale]);
    }
    vi.useRealTimers();
    switchOff();
    const published = await render(names);
    for (const locale of SUPPORTED_LOCALES) for (const name of names) expect(published[name][locale]).not.toContain(escaped(said[0].text[locale]));
  }, 60_000);

  it("a page that is changed by itself after a step has the newer date", async () => {
    const version = { date: LATER, afterTexts: true, changes: [{ tr: "Yeni", en: "New" }] };
    switchOn({ ...NO_STEPS, ageLifeosPage: FIRST });
    vi.doMock("@/data/legal-versions", () => ({ LEGAL_VERSIONS: { ...LEGAL_VERSIONS, "privacy-lifeos": { ...LEGAL_VERSIONS["privacy-lifeos"], current: version } } }));
    const { legalDoc, lastUpdated } = await import("@/lib/legal-text");
    expect(lastUpdated("privacy-lifeos")).toBe(LATER);
    expect(legalDoc("privacy-lifeos").current.changes).toEqual(version.changes);
    expect(legalDoc("privacy-lifeos").archive.map(({ date }) => date)).toEqual([FIRST, ...LEGAL_VERSIONS["privacy-lifeos"].archive.map(({ date }) => date)]);
  });

  it("runs backwards, also when a page was changed twice after a step", async () => {
    const own = LEGAL_VERSIONS["privacy-lifeos"];
    switchOn({ ...NO_STEPS, ageLifeosPage: FIRST });
    vi.doMock("@/data/legal-versions", () => ({ LEGAL_VERSIONS: { ...LEGAL_VERSIONS, "privacy-lifeos": { current: { ...own.current, date: TODAY, afterTexts: true }, archive: [{ date: LATER, changes: [] }, ...own.archive] } } }));
    const { legalDoc } = await import("@/lib/legal-text");
    expect(legalDoc("privacy-lifeos").archive.map(({ date }) => date).slice(0, 2)).toEqual([LATER, FIRST]);
  });
});

describe("on", () => {
  let pages: Record<PageName, Record<string, string>>;
  beforeAll(async () => {
    vi.stubEnv("LEADS_ENABLED", "1");
    vi.stubEnv("REQUEST_GATE_ENABLED", "1");
    vi.stubEnv("ALTCHA_ENABLED", "1");
    vi.stubEnv("NEXT_PUBLIC_ATTRIBUTION_ENABLED", "1");
    vi.stubEnv("NEXT_PUBLIC_FIELD_SPEED_ENABLED", "1");
    vi.stubEnv("NEXT_PUBLIC_W8_EXPERIENCE", "1");
    switchOn(NO_STEPS);
    pages = await render();
  }, 120_000);

  it.each(SUPPORTED_LOCALES)("%s: every paragraph without a condition is on its page, none with one is", (locale) => {
    for (const { id, when, any, unless, none, text } of withText) {
      expect(pages[pageOf(id)][locale].split(escaped(text[locale])).length - 1, `${id} ${when ?? any ?? ""}`).toBe(shows({ when, any, unless, none }, []) ? 1 : 0);
    }
    // The paragraphs without a step that the deletion page shares with the app privacy page.
    for (const id of ["motion.receipt", "motion.backups"] as const) {
      expect(pages.deletion[locale], id).toContain(escaped(reworded("delete-motion", locale, LEGAL_TEXT.paragraphs[id].find(({ when }) => !when)!.text![locale])));
    }
    for (const section of PRIVACY_NOTICE!.sections) {
      expect(pages.privacy[locale]).toContain(escaped(section.title[locale]));
      for (const paragraph of section.paragraphs) {
        expect(pages.privacy[locale].includes(escaped(noticeText(PRIVACY_NOTICE!, paragraph.text, locale, COMPANIES))), section.id).toBe(paragraph.when !== "formClosed");
        for (const { text } of paragraph.later ?? []) expect(pages.privacy[locale]).not.toContain(escaped(text[locale]));
      }
    }
  });

  it.each(SUPPORTED_LOCALES)("%s: names the host of the notice, fills every value and line", (locale) => {
    for (const name of NAMES) {
      const html = pages[name][locale];
      expect(html, name).not.toMatch(/Netlify/i);
      expect(html.match(/\{[A-Za-z]+\}/g), name).toBeNull();
      if (["privacy", "terms", "motion", "lifeos", "braavolabs", "burunfarki"].includes(name)) expect(html, name).toContain(PLACE[locale]);
    }
    expect(pages.privacy[locale]).toContain("Cloudflare, Inc.");
    expect(pages.motion[locale]).toContain("Cloudflare, Inc.");
  });

  it.each(SUPPORTED_LOCALES)("%s: a changed page has the day and says what changed, the earlier version is in the list", (locale) => {
    expect(pages.privacy[locale]).toContain(FIRST);
    for (const [name, doc] of Object.entries(DOC) as [PageName, LegalDocKey][]) {
      const notes = LEGAL_TEXT.notes.filter(({ docs, step }) => docs.includes(doc) && !step);
      for (const { text } of notes) expect(pages[name][locale], name).toContain(escaped(text[locale]));
      expect(pages[name][locale].includes(FIRST), name).toBe(notes.length > 0);
      expect(pages[name][locale], name).toContain(LEGAL_VERSIONS[doc].current.date);
    }
    for (const { docs, step, text } of LEGAL_TEXT.notes) {
      if (step) for (const [name, doc] of Object.entries(DOC)) if (docs.includes(doc)) expect(pages[name as PageName][locale]).not.toContain(escaped(text[locale]));
    }
  });

  // Together the steps cover every part with a condition; the three of the age paragraph are read in every state below.
  it.each(LEGAL_STEP_NAMES)("the step %s shows its own paragraphs from its day and no others", async (step) => {
    const inNotice = PRIVACY_NOTICE!.sections.flatMap(({ paragraphs }) => paragraphs.flatMap(({ later }) => later ?? [])).filter((sentence) => sentence.step === step);
    const own = withText.filter(({ when, any, unless, none }) => [when, any, unless, none].some((names) => names?.includes(step)));
    expect(own.length + inNotice.length).toBeGreaterThan(0);
    const names = [...new Set<PageName>([...own.map(({ id }) => pageOf(id)), ...(inNotice.length > 0 ? ["privacy" as const] : [])])];
    const active = [...before(step), step];
    vi.stubEnv("LEADS_ENABLED", "1");
    vi.stubEnv("NEXT_PUBLIC_ATTRIBUTION_ENABLED", "1");
    // A sentence of the notice asks for a notice of that day; the pages of the apps have their own versions.
    switchOn(only(step), inNotice.length > 0 ? LATER : FIRST);
    const now = await render(names);
    const shared = ({ receipt: "motion.receipt", mailbox: "motion.support" } as Partial<Record<LegalStep, ParagraphId>>)[step];
    const deletion = shared ? (await render(["deletion"])).deletion : null;
    const name = (locale: Locale, value: string) => escaped(active.includes("accountName") ? renamed(locale, value) : value);
    for (const locale of SUPPORTED_LOCALES) {
      for (const part of withText.filter((one) => names.includes(pageOf(one.id)))) {
        // The earlier terms at the end of the page keep the words of their day.
        const html = now[pageOf(part.id)][locale].replace(EARLIER, "");
        expect(stands(html, part, active, locale, (value) => name(locale, value)), `${part.id} ${locale}`).toBe(shows(part, active));
      }
      for (const { text } of inNotice) expect(now.privacy[locale]).toContain(escaped(text[locale]));
      if (shared) {
        for (const { when, text } of LEGAL_TEXT.paragraphs[shared]) if (text) expect(deletion![locale].includes(escaped(reworded("delete-motion", locale, text[locale])))).toBe(Boolean(when));
      }
      for (const note of LEGAL_TEXT.notes.filter((one) => one.step === step)) {
        for (const [page, doc] of Object.entries(DOC) as [PageName, LegalDocKey][]) {
          if (!note.docs.includes(doc) || !names.includes(page)) continue;
          expect(now[page][locale]).toContain(escaped(note.text[locale]));
          expect(now[page][locale]).toContain(LATER);
        }
      }
    }
  }, 60_000);

  it("a page that a step changes says so in a note of that step", () => {
    for (const { id, when, any } of withText) {
      for (const step of [...(when ?? []), ...(any ?? [])]) {
        const doc = DOC[pageOf(id)]!;
        expect(LEGAL_TEXT.notes.some((note) => note.step === step && note.docs.includes(doc)), `${id} ${step}`).toBe(true);
      }
    }
  });

  /** Every set of steps that `LEGAL_STEP_AFTER` allows. */
  const allowed = Array.from({ length: 2 ** LEGAL_STEP_NAMES.length }, (_none, bits) => LEGAL_STEP_NAMES.filter((_name, index) => bits & (1 << index)))
    .filter((steps) => steps.every((step) => before(step).every((earlier) => steps.includes(earlier))));

  it("one text of each paragraph that is written anew for a step is shown, whichever steps have their day", () => {
    const whole = Object.entries(LEGAL_TEXT.paragraphs).filter(([, list]) => list.some(({ none }) => none));
    expect(whole.map(([id]) => id)).toEqual(["motion.approval", "motion.minorPurchases", "motion.recording", "motion.requestCounter", "motion.subscriptionStays", "motion.teens", "terms.age", "terms.motion"]);
    for (const [id, list] of whole) {
      for (const steps of allowed) {
        // The words on people under 18 follow one sentence for each age step.
        const ages = id === "terms.age" ? steps.filter((step) => step === "ageLifeos" || step === "ageBraavolabs").length : 0;
        // The request counter is not on the page before its first step.
        const count = id === "motion.requestCounter" && !steps.includes("approvalRecords") ? 0 : 1 + ages;
        expect(list.filter((part) => shows(part, steps)).length, `${id}: ${steps}`).toBe(count);
      }
    }
  });

  it("each fact of the approval stands in the text only from its own step on", () => {
    // Read in the words, so that a text under the wrong step is seen: [words, shown while these steps have their day].
    const facts: [ParagraphId, string, (steps: readonly LegalStep[]) => boolean][] = [
      ["motion.approval", "we count approval requests", (steps) => steps.includes("approvalRecords")],
      ["motion.approval", "an automatic cleanup job deletes the digest", (steps) => steps.includes("approvalCleanup")],
      ["motion.approval", "if declined, the account is deleted", (steps) => !steps.includes("approvalRefusal")],
      ["motion.approval", "A refusal is final", (steps) => steps.includes("approvalRefusal")],
      ["motion.approval", "Take the approval back", (steps) => steps.includes("approvalByLink")],
      ["motion.requestCounter", "automatic cleanup job within 30 days", (steps) => steps.includes("counterCleanup")],
      ["motion.receipt", "then deleted by an automatic cleanup job", (steps) => steps.includes("receipt")],
      ["terms.motion", "when an account is deleted because a parent declines", (steps) => !steps.includes("approvalRefusal")],
      ["terms.motion", "A parent's refusal does not cancel it either", (steps) => steps.includes("approvalRefusal")],
      ["motion.teens", "until a parent or guardian approves", (steps) => !steps.includes("approvalRefusal")],
      ["motion.minorPurchases", "until it is given", (steps) => !steps.includes("approvalRefusal")],
      ["motion.subscriptionStays", "A parent's refusal does not cancel it either", (steps) => steps.includes("approvalRefusal")],
    ];
    const wrong = facts.flatMap(([id, words, expected]) => allowed.filter((steps) => {
      const shown = LEGAL_TEXT.paragraphs[id].filter((part) => shows(part, steps)).map(({ text }) => text?.en ?? "").join(" ");
      return shown.includes(words) !== expected(steps);
    }).map((steps) => `${id} "${words}": ${steps}`));
    expect(wrong).toEqual([]);
  });

  it("a step changes the same sentences of the approval in each of its texts, in every language", () => {
    // The facts above are read in English; this sees two texts of another language that changed places.
    const list = LEGAL_TEXT.paragraphs["motion.approval"];
    const textAt = (steps: LegalStep[], locale: Locale) => {
      const parts = list.filter((part) => shows(part, steps));
      expect(parts.length, `${steps}`).toBe(1);
      return parts[0].text![locale];
    };
    const change = (from: LegalStep[], step: LegalStep, locale: Locale) => {
      const [old, next] = [from, [...from, step]].map((steps) => textAt(steps, locale).split(/(?<=[.。।؟?!])\s*/));
      return { gone: old.filter((sentence) => !next.includes(sentence)), come: next.filter((sentence) => !old.includes(sentence)) };
    };
    const records: LegalStep[] = ["approvalRecords"];
    const refusal: LegalStep[] = [...records, "approvalRefusal"];
    const link: LegalStep[] = [...refusal, "approvalByLink"];
    for (const locale of SUPPORTED_LOCALES) {
      const cleanup = change(records, "approvalCleanup", locale);
      expect(cleanup.gone.length, locale).toBeGreaterThan(0);
      for (const from of [refusal, link]) expect(change(from, "approvalCleanup", locale), `${locale} ${from}`).toEqual(cleanup);
      expect(change([...records, "approvalCleanup"], "approvalRefusal", locale), locale).toEqual(change(records, "approvalRefusal", locale));
      expect(change([...refusal, "approvalCleanup"], "approvalByLink", locale), locale).toEqual(change(refusal, "approvalByLink", locale));
      // What the first text says of the answer "no" goes with the step of the refusal, not before.
      const first = textAt([], locale).split(/(?<=[.。।؟?!])\s*/);
      expect(change(records, "approvalRefusal", locale).gone.some((sentence) => first.includes(sentence)), locale).toBe(true);
      expect(change(records, "approvalRefusal", locale).come.some((sentence) => first.includes(sentence)), locale).toBe(false);
    }
  });

  it("the terms say from the step of the refusal on that a refusal ends no subscription, in every language", () => {
    const [old, next] = LEGAL_TEXT.paragraphs["terms.motion"];
    for (const locale of SUPPORTED_LOCALES) {
      // The last sentence of the paragraph on the Motion page; French says it in other words.
      const words = locale === "fr" ? "Le refus d'un parent ne l'annule pas non plus" : LEGAL_TEXT.paragraphs["motion.subscriptionStays"][1].text![locale].split(/(?<=[.。।])\s*/).filter(Boolean).at(-1)!;
      expect(next.text![locale], locale).toContain(words);
      expect(old.text![locale], locale).not.toContain(words);
    }
  });

  it("the sentence on the request form is on both pages only while the form is open, with the way to the notice", async () => {
    for (const open of ["1", "0"]) {
      vi.useRealTimers();
      vi.stubEnv("LEADS_ENABLED", open);
      switchOn(NO_STEPS);
      const now = await render(["motion", "deletion"]);
      for (const locale of SUPPORTED_LOCALES) {
        const text = LEGAL_TEXT.paragraphs["motion.webForm"][0].text![locale];
        expect(now.motion[locale].includes(escaped(text)), locale).toBe(open === "1");
        expect(now.deletion[locale].includes(`${escaped(reworded("delete-motion", locale, text))} <a href="/privacy"`), locale).toBe(open === "1");
      }
    }
  }, 60_000);

  it("a row that waits for its day leaves no empty line", () => {
    for (const locale of SUPPORTED_LOCALES) for (const name of ["motion", "deletion"] as const) expect(pages[name][locale]).not.toMatch(/<li>(?:· )?<\/li>|<p[^>]*><\/p>/);
  });

  it("all steps: every later paragraph is shown, every one it replaces is gone, and one name of the account is left", async () => {
    vi.stubEnv("LEADS_ENABLED", "1");
    switchOn(ALL_STEPS);
    const now = await render();
    for (const locale of SUPPORTED_LOCALES) {
      for (const part of withText) {
        const shown = stands(now[pageOf(part.id)][locale], part, LEGAL_STEP_NAMES, locale, (value) => escaped(renamed(locale, value)));
        expect(shown, `${part.id} ${locale}`).toBe(shows(part, LEGAL_STEP_NAMES));
      }
      for (const name of NAMES) {
        // The list of earlier versions keeps the words of its day.
        // The site notice speaks of the deletion pages of LifeOS and Motion, not of an account.
        const text = now[name][locale].replace(/<details class="mt-4">[\s\S]*?<\/details>/g, "").replace(EARLIER, "").replace(/LifeOS ve Motion hesap silme sayfaları|LifeOS 和 Motion 账户删除页面/, "");
        for (const [pattern] of LEGAL_TEXT.accountName.rules[locale]) expect(text, `${name} ${locale}`).not.toMatch(new RegExp(pattern));
        expect(text, `${name} ${locale}`).not.toContain(LEGAL_TEXT.accountName.subject[0]);
      }
    }
  }, 120_000);
});

describe("the terms on people under 18", () => {
  const [LIFEOS, BRAAVOLABS, ALONE, BESIDE] = LEGAL_TEXT.paragraphs["terms.age"].map(({ text }) => text!);
  const THREE = ["accountName", "ageBraavolabs", "ageLifeos"] as const;
  type Days = Pick<LegalSteps, (typeof THREE)[number]>;
  const DAYS = [null, FIRST, LATER];
  const states: Days[] = DAYS.flatMap((accountName) => DAYS.flatMap((ageBraavolabs) => DAYS.map((ageLifeos) => ({ accountName, ageBraavolabs, ageLifeos }))));
  const count = (html: string, value: string) => html.split(value).length - 1;
  /** The paragraph, put together by hand and not by the conditions in the file. */
  const paragraph = (locale: Locale, { accountName, ageBraavolabs, ageLifeos }: Days) => {
    const said = joinSentences(locale, [...(ageLifeos ? [LIFEOS[locale]] : []), ...(ageBraavolabs ? [BRAAVOLABS[locale]] : []), (ageLifeos || ageBraavolabs ? BESIDE : ALONE)[locale]]);
    return accountName ? renamed(locale, said) : said;
  };
  /** The words of both forms, from the second letter of the first one on: after the opening a language may write a small letter. */
  const shared = (locale: Locale) => ALONE[locale].slice(1);
  const opening = (locale: Locale) => BESIDE[locale].slice(0, -shared(locale).length);

  it("beside an age step it is the same text with an opening for the Motion apps, in every language", () => {
    for (const locale of SUPPORTED_LOCALES) {
      expect(BESIDE[locale], locale).toBe(`${opening(locale)}${shared(locale)}`);
      expect(opening(locale), locale).toMatch(/Motion.{3}/);
      expect(opening(locale).at(-1)!.toLowerCase(), locale).toBe(ALONE[locale][0].toLowerCase());
      // The step of the new name changes the account and leaves the apps.
      expect(renamed(locale, opening(locale)), locale).toBe(opening(locale));
      expect(renamed(locale, ALONE[locale]), locale).toMatch(/Yula[ -]Lab/);
    }
  });

  const MINOR = "you are under 18, you may need to accept these terms with the knowledge and approval of a parent or guardian;";
  it.each([
    [{}, `If ${MINOR} a Motion account is for people aged 13 and over.`],
    [{ accountName: FIRST }, `If ${MINOR} a Yula Lab account is for people aged 13 and over.`],
    [{ ageLifeos: FIRST }, `LifeOS is for people aged 18 and over; if you are under 18, please do not use it. For Motion apps: if ${MINOR} a Motion account is for people aged 13 and over.`],
    [{ ageBraavolabs: FIRST, accountName: FIRST }, `Braavolabs is for people aged 18 and over; if you are under 18, please do not use it. For Motion apps: if ${MINOR} a Yula Lab account is for people aged 13 and over.`],
  ])("reads in English with %o", (steps, said) => {
    expect(paragraph("en", { accountName: null, ageBraavolabs: null, ageLifeos: null, ...steps })).toBe(`${said} A parent or guardian can send requests about their child's account and purchases to support@yulalab.com.`);
  });

  // 27 states: each step without a day, on the first day or later, so also the same day and either order.
  it.each(states)("name $accountName, Braavolabs $ageBraavolabs, LifeOS $ageLifeos: the right form once, in every language", async (state) => {
    switchOn({ ...NO_STEPS, ...state });
    const { terms } = await render(["terms"]);
    const { legalDoc } = await import("@/lib/legal-text");
    const { current, archive } = legalDoc("terms");
    const noted = [...current.changes.map(({ tr }) => [current.date, tr]), ...archive.flatMap(({ date, changes }) => changes.map(([tr]) => [date, tr]))];
    // Below stand the terms of the day before the last significant change.
    const second = state.ageBraavolabs === LATER || state.ageLifeos === LATER;
    const onFirst = Object.fromEntries(THREE.map((step) => [step, state[step] === FIRST ? FIRST : null])) as Days;
    for (const locale of SUPPORTED_LOCALES) {
      const earlier = EARLIER.exec(terms[locale])![0];
      const now = terms[locale].replace(EARLIER, "");
      // The last words of their paragraph on the page.
      expect(count(now, ` ${escaped(paragraph(locale, state))}</p>`), locale).toBe(1);
      // One form with one name; beside "18 and over" only the one that speaks of the Motion apps.
      const [old, next] = [shared(locale), renamed(locale, shared(locale))].map(escaped);
      expect([count(now, old), count(now, next)], locale).toEqual(state.accountName ? [0, 1] : [1, 0]);
      const age = Boolean(state.ageLifeos || state.ageBraavolabs);
      expect(count(now, `${escaped(opening(locale))}${state.accountName ? next : old}`), locale).toBe(age ? 1 : 0);
      expect([LIFEOS, BRAAVOLABS].map((text) => count(now, escaped(text[locale]))), locale).toEqual([state.ageLifeos ? 1 : 0, state.ageBraavolabs ? 1 : 0]);
      expect(count(earlier, ` ${escaped(second ? paragraph(locale, onFirst) : inForce.age[locale])}</p>`), locale).toBe(1);
    }
    // "What changed" says it on the day of the step, and nothing of a step without a day.
    for (const step of THREE) {
      const notes = LEGAL_TEXT.notes.filter((one) => one.step === step && one.docs.includes("terms"));
      expect(notes).toHaveLength(1);
      const days = noted.filter(([, text]) => text === notes[0].text.tr).map(([day]) => day);
      expect(days.includes(state[step] ?? ""), step).toBe(state[step] !== null);
      if (state[step] === null) expect(days, step).toEqual([]);
    }
  }, 60_000);

  it("only the note on the new name gives the account a name, so the others are true with either", () => {
    for (const { step, text } of LEGAL_TEXT.notes.filter(({ docs }) => docs.includes("terms"))) {
      if (step === "accountName") continue;
      for (const locale of SUPPORTED_LOCALES) {
        expect(renamed(locale, text[locale]), `${step} ${locale}`).toBe(text[locale]);
        expect(text[locale], `${step} ${locale}`).not.toMatch(/Yula Lab (?:account|hesab)|Yula-Lab-Kont/);
      }
    }
  });
});

describe("the wording", () => {
  const rules = Object.entries(LEGAL_WORDING).flatMap(([page, languages]) =>
    Object.entries(languages ?? {}).flatMap(([locale, pairs]) => (pairs ?? []).map(([from, to]) => ({ page: page as "all" | LegalPage, locale: locale as Locale, from, to }))));
  const pagesOf = (page: "all" | LegalPage) => (Object.keys(WORDED) as PageName[]).filter((name) => page === "all" || WORDED[name] === page);
  const digits = (value: string) => value.match(/\p{Nd}+/gu) ?? [];

  it("changes names and forms only: known pages and languages, the same numbers, nothing to change twice", () => {
    expect(rules.length).toBeGreaterThan(30);
    for (const { page, locale, from, to } of rules) {
      expect(page === "all" || Object.values(WORDED).includes(page), page).toBe(true);
      expect(SUPPORTED_LOCALES).toContain(locale);
      expect(digits(to), from).toEqual(digits(from));
      expect(`${from}${to}`).not.toMatch(/[{}]/);
      for (const other of rules) if (other.locale === locale && (other.page === page || other.page === "all")) expect(to.includes(other.from), `${to} / ${other.from}`).toBe(false);
    }
  });

  it("every published form is on a page today, and with the switch on none of them is left", async () => {
    vi.stubEnv("LEADS_ENABLED", "1");
    const names = Object.keys(WORDED) as PageName[];
    switchOff();
    const published = await render(names);
    // The list of earlier versions and the earlier terms keep the words of their day.
    const own = (html: string) => html.replace(/<details class="mt-4">[\s\S]*?<\/details>/g, "").replace(EARLIER, "");
    const on = [];
    for (const steps of [NO_STEPS, ALL_STEPS]) {
      vi.useRealTimers();
      switchOn(steps);
      on.push(await render(names));
    }
    const next = JSON.stringify(LEGAL_TEXT.paragraphs);
    for (const { page, locale, from, to } of rules) {
      const where = `${page} ${locale} ${from}`;
      const mine = pagesOf(page);
      // The terms write the name of the company as they were published, until the next texts.
      const written = (name: PageName) => escaped(name === "terms" ? from.replaceAll("Yula Lab", "YULA Lab") : from);
      expect(mine.some((name) => published[name][locale].includes(written(name))) || next.includes(from), where).toBe(true);
      expect(on.some((pages) => mine.some((name) => own(pages[name][locale]).includes(escaped(to)))), where).toBe(true);
      for (const pages of on) for (const name of mine) expect(own(pages[name][locale]).includes(escaped(from)), `${where} on ${name}`).toBe(false);
    }
  }, 180_000);

  it("a page whose words change says so, and the deletion pages speak to one person in Turkish", async () => {
    const changed = new Set(rules.flatMap(({ page, locale, from }) => pagesOf(page).filter((name) => {
      const source = { terms: "terms", motion: "privacy/motion", lifeos: "privacy/lifeos", braavolabs: "privacy/braavolabs", deletion: "delete-account/motion" }[name as string];
      if (!source) return false;
      const pairs = [...read(`src/app/[locale]/${source}/page.tsx`).matchAll(/\btext\(locale, ("(?:[^"\\]|\\.)*"), ("(?:[^"\\]|\\.)*")/g)].map((match) => [JSON.parse(match[1]), JSON.parse(match[2])] as const);
      return pairs.some(([tr, en]) => publishedText(locale, tr, en).includes(from));
    })));
    const notes = LEGAL_TEXT.notes.filter(({ step, terms, docs }) => !step && terms === "words" && docs.includes("delete-motion"));
    expect(notes).toHaveLength(1);
    const [note] = notes;
    expect([...changed].map((name) => DOC[name]!).sort()).toEqual([...note.docs].sort());
    switchOn(ALL_STEPS);
    const { deletion, lifeosDeletion } = await render(["deletion", "lifeosDeletion"]);
    for (const html of [deletion.tr, lifeosDeletion.tr]) {
      const now = words(html.replace(/<details[\s\S]*?<\/details>/g, ""));
      expect(now.match(/\p{L}+(?:[sş][ıiuü]n[ıiuü]z|[ıiuü]n[ıiuü]z(?:[dt][ae]n?|[ıiuü]n?|[ae])?|(?:gönder|öğren|yaz|sil|kaldır|et|ed)[iıuü]n)(?!\p{L})/giu) ?? []).toEqual([]);
    }
  }, 60_000);

  it("German speaks to the reader with Sie, Polish not only to men", async () => {
    vi.stubEnv("LEADS_ENABLED", "1");
    switchOn(NO_STEPS);
    const names = Object.keys(WORDED) as PageName[];
    const now = await render(names);
    for (const name of names) {
      const own = (locale: Locale) => words(now[name][locale].replace(EARLIER, "").replace(/<form[\s\S]*?<\/form>/g, ""));
      expect(own("de").match(/(?<!\p{L})(?:du|dich|dir|deine?[mnrs]?|euch|euer|eure[mnrs]?)(?!\p{L})/giu) ?? [], name).toEqual([]);
      expect(own("de").match(/(?<!\p{L})(?:Sende|Schreibe?|Öffne|Wähle|Lösche|Kopiere|Gib|Nenne|Nutze|Tippe|Prüfe|Verwende|Beantrage|Kündige|Lies)(?!\p{L})/gu) ?? [], name).toEqual([]);
      expect((own("pl").match(/\p{L}+(?:łeś|byś)(?!\p{L})(?: lub \p{L}+łaś)?/gu) ?? []).filter((one) => !/^(\p{L}+)łeś lub \1łaś$/u.test(one)), name).toEqual([]);
    }
  }, 60_000);
});

describe("the rights in the site notice", () => {
  it("are those of the app pages, with the way to complain", () => {
    const [rights, complain] = PRIVACY_NOTICE!.sections.find(({ id }) => id === "rights")!.paragraphs;
    expect(rights.text).toEqual(DATA_RIGHTS_COPY);
    const page = read("src/app/[locale]/privacy/lifeos/page.tsx");
    const [, tr, en] = /text\(locale, "([^"]*rızanızı dilediğiniz zaman[^"]*)", "([^"]*)"\)/.exec(page)!;
    for (const locale of SUPPORTED_LOCALES) {
      const whole = publishedText(locale, tr, en);
      // In Arabic the sentence begins there with "and".
      expect(whole.endsWith(complain.text[locale]), locale).toBe(true);
      expect(complain.text[locale]).not.toContain("LifeOS");
    }
  });
});

describe("the mail people write to us", () => {
  it("has one text on the app pages, which begins with the sentence of the site notice", () => {
    const [notice] = PRIVACY_NOTICE!.sections.flatMap(({ paragraphs }) => paragraphs.flatMap(({ later }) => later ?? [])).filter(({ step }) => step === "mailbox");
    const own = LEGAL_TEXT.paragraphs["motion.support"][1].text!;
    expect(LEGAL_TEXT.paragraphs["lifeos.support"]).toEqual(LEGAL_TEXT.paragraphs["motion.support"]);
    for (const locale of SUPPORTED_LOCALES) {
      expect(own[locale].startsWith(notice.text[locale]), locale).toBe(true);
      expect(own[locale]).toContain("support@yulalab.com");
    }
  });
});

describe("the notice says what the code does", () => {
  const notice = PRIVACY_NOTICE!;
  const section = (id: string) => notice.sections.find((one) => one.id === id)!;
  const full = (id: string, locale: Locale) => section(id).paragraphs.map((one) => noticeParagraph(notice, one, locale, NO_STEPS, COMPANIES)).join("\n");

  it.each(SUPPORTED_LOCALES)("%s: names every cookie and every stored value, and no cookie the code does not have", (locale) => {
    const browser = section("browser").paragraphs;
    const always = browser.filter(({ when }) => !when).map(({ text }) => text[locale]).join("\n");
    for (const name of ["NEXT_LOCALE", THEME_STORAGE_KEY, "yula.links.locale"]) expect(always).toContain(name);
    const visits = browser.filter(({ when }) => when === "eventsOn").map(({ text }) => text[locale]).join("\n");
    for (const name of [CHOICE_COOKIES.visits, SESSION_STORAGE_KEY, UTM_STORAGE_KEY]) expect(visits).toContain(name);
    // What the opening keeps in the tab, read from its own source; the page shows it only while the opening is on.
    const source = readdirSync(path.join(root, "src/components/experience"), { recursive: true, encoding: "utf8" })
      .filter((file) => /\.tsx?$/.test(file)).map((file) => read(`src/components/experience/${file}`)).join("\n");
    expect([...source.matchAll(/_KEY = "(yula\.[\w.-]+)"/g)].map((match) => match[1]).sort()).toEqual([...OPENING_KEYS].sort());
    // Every write names its key by a constant, and the history holds what the text lists: address, place, time, preview.
    expect([...source.matchAll(/(?:session|local)Storage\.setItem\((\w+)/g)].map((match) => match[1]).sort()).toEqual(["LINEAR_SCROLL_KEY", "SOUND_PROMPT_KEY"]);
    expect(source.match(/(?:session|local)Storage\.setItem\(/g)).toHaveLength(2);
    const fields = (type: string) => [...new RegExp(`type ${type} = \\{([^}]+)\\}`).exec(source)![1].matchAll(/(\w+):/g)].map((match) => match[1]);
    expect(fields("JourneyHistory")).toEqual(["pathname", "scrollY", "documentStartedAt", "entryId"]);
    expect(fields("PreviewHistory")).toEqual(["slug", "scrollY", "href", "pathname", "documentStartedAt", "scrollRestoration"]);
    const opening = browser.filter(({ when }) => when === "openingOn").map(({ text }) => text[locale]).join("\n");
    for (const name of OPENING_KEYS) {
      expect(opening).toContain(name);
      expect(browser.filter(({ when }) => when !== "openingOn").some(({ text }) => text[locale].includes(name))).toBe(false);
    }
    const speed = browser.filter(({ when }) => when === "speedOn").map(({ text }) => text[locale]).join("\n");
    expect(speed).toContain(CHOICE_COOKIES.speed);
    const named = notice.sections.flatMap(({ id }) => full(id, locale).match(/yula_\w+/g) ?? []);
    expect([...new Set(named)].sort()).toEqual(Object.values(CHOICE_COOKIES).sort());
    // The answers are kept for twelve months, both of them.
    const months = (value: string) => (value.replace(/\p{Nd}/gu, (digit) => (/\d/.test(digit) ? digit : String("٠١٢٣٤٥٦٧٨٩".indexOf(digit) >= 0 ? "٠١٢٣٤٥٦٧٨٩".indexOf(digit) : "०१२३४५६७८९".indexOf(digit)))).match(/\d+/g) ?? []).map(Number);
    expect(CHOICE_SECONDS).toBe(365 * 24 * 60 * 60);
    expect(months(visits)).toEqual([12]);
    expect(months(speed)).toEqual([12]);
  });

  it.each(SUPPORTED_LOCALES)("%s: asks for exactly the purposes of the code and says where the choice is changed", (locale) => {
    const conditions = section("measurement").paragraphs.map(({ when }) => when).filter(Boolean);
    expect([...new Set(conditions)].sort()).toEqual(["eventsOn", "speedOn"]);
    expect([...PURPOSES].sort()).toEqual(["speed", "visits"]);
    for (const when of ["eventsOn", "speedOn"]) {
      const said = section("measurement").paragraphs.filter((one) => one.when === when).map(({ text }) => text[locale]).join("\n");
      expect(said, when).toContain("Global Privacy Control");
      expect(said, when).toContain("Do Not Track");
      if (when === "eventsOn") expect(said).toContain(`yulalab.com${CHOICE_PATH}`);
    }
  });

  it("gives each period where its record is described", () => {
    const where: Record<keyof typeof PRIVACY_PERIODS, string> = {
      contactDays: "contact", queueDays: "contact", deliveredHours: "contact",
      requestDays: "data-request", openRequestDays: "data-request", requestProofYears: "data-request", linkHours: "data-request",
      limitHours: "protection", proofMinutes: "protection", memorySeconds: "protection",
      eventDays: "measurement", speedWeeks: "measurement", backupDays: "recipients",
    };
    for (const [name, id] of Object.entries(where)) {
      for (const locale of SUPPORTED_LOCALES) expect(section(id).paragraphs.some(({ text }) => text[locale].includes(`{${name}}`)), `${name} ${locale}`).toBe(true);
    }
  });

  it("gives each recipient a paragraph of its own", () => {
    const named = section("recipients").paragraphs.flatMap(({ text }) => [...text.tr.matchAll(/\{([a-zA-Z]+)\}/g)].map((match) => match[1]));
    expect(named).toEqual(["host", "database", "mailSender", "mailSenderCompany", "mailbox", "mailboxCompany", "consentService", "backup", "backupDays"]);
  });

  it("the job that deletes runs once a day and reaches every record with a period", () => {
    expect(section("deletion").paragraphs[0].text.en).toContain("The cleanup job runs once a day.");
    expect(section("data-request").paragraphs[1].text.en).toContain("deleted by an automatic job that runs once a day (the cleanup job)");
    const daily = "0 1 * * *";
    expect(JSON.parse(read("workers/purge/wrangler.jsonc").replace(/^\s*\/\/.*$/gm, "")).triggers.crons).toEqual([daily]);
    expect(read("netlify/functions/purge-daily.ts")).toContain(`schedule: "${daily}"`);
    const route = read("src/app/api/purge/route.ts");
    const step: Partial<Record<keyof typeof PRIVACY_PERIODS, string>> = {
      contactDays: "purgeExpiredLeads", queueDays: "purgeExpiredOutbox", deliveredHours: "purgeExpiredOutbox",
      requestDays: "purgeDataRequestResidue", openRequestDays: "purgeDataRequestResidue", requestProofYears: "purgeRequestProofs",
      eventDays: "purgeExpiredAttributions", limitHours: "purgeRequestGate", proofMinutes: "purgeRequestGate", speedWeeks: "purgeFieldSpeed",
    };
    for (const [name, call] of Object.entries(step)) expect(route, name).toContain(`await ${call}(pool, now)`);
    // The others are no rows: the link of a mail, the memory of the server, the copy at the backup's place.
    expect(Object.keys(PRIVACY_PERIODS).filter((name) => !(name in step)).sort()).toEqual(["backupDays", "linkHours", "memorySeconds"]);
  });
});
