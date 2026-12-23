import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { ReactElement } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { PRIVACY_PERIODS } from "@/data/privacy-facts";
import { PRIVACY_NOTICE } from "@/data/privacy-notice";
import { LEGAL_VERSIONS, type LegalDocKey } from "@/data/legal-versions";
import { LEGAL_PLACES } from "@/data/legal-places";
import { LEGAL_STEP_NAMES, LEGAL_STEPS, type LegalStep, type LegalSteps } from "@/data/legal-steps";
import { NEXT_NOTICE_VERSION, PRIVACY_NOTICE_LIVE } from "@/data/privacy-notice-switch";
import { SUPPORTED_LOCALES, type Locale } from "@/i18n/locales";
import { SESSION_STORAGE_KEY, UTM_STORAGE_KEY } from "@/lib/analytics/client";
import { LEGAL_TEXT, legalDayProblems, legalTextProblems, type LegalText, type ParagraphId } from "@/lib/legal-text";
import { CHOICE_COOKIES, CHOICE_PATH, CHOICE_SECONDS, PURPOSES } from "@/lib/measurement-choice";
import { noticeParagraph, noticeText } from "@/lib/privacy-notice";
import { THEME_STORAGE_KEY } from "@/lib/theme";

vi.mock("next-intl/server", () => ({ setRequestLocale: vi.fn() }));
vi.mock("@/i18n/navigation", () => ({ Link: "a" }));

/**
 * YL-025, YL-045, YL-053: the next legal texts behind one switch.
 *  off   the pages are, byte for byte, the pages without the modules of the next texts;
 *  on    every language has the whole text, and what the text says is what the code does;
 *  steps a paragraph with a day of its own stays out until that day is written down.
 * The days, and the text in the place, are made up.
 */
const FIRST = "2099-01-05";
const LATER = "2099-01-06";
const TODAY = "2099-01-10";
const root = path.resolve(import.meta.dirname, "..");
const read = (rel: string) => readFileSync(path.join(root, rel), "utf8");
const each = (make: (locale: Locale) => string) =>
  Object.fromEntries(SUPPORTED_LOCALES.map((locale) => [locale, make(locale)])) as Record<Locale, string>;
const MESSAGES = Object.fromEntries(SUPPORTED_LOCALES.map((locale) => [locale, JSON.parse(read(`messages/${locale}.json`))]));
const PLACE = each((locale) => `Made-up place ${locale.replace(/[^A-Za-z]/g, "")}`);
const NO_STEPS = Object.fromEntries(LEGAL_STEP_NAMES.map((name) => [name, null])) as LegalSteps;
const ALL_STEPS = Object.fromEntries(LEGAL_STEP_NAMES.map((name) => [name, FIRST])) as LegalSteps;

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
/** The paragraphs as they follow each other on each page. Two of the app privacy page stand on the deletion page as well. */
const ORDER: Record<string, ParagraphId[]> = {
  terms: [
    "terms.age", "terms.subscriptions", "terms.motion", "terms.trial", "terms.closing", "terms.law",
  ],
  "privacy/motion": [
    "motion.scope", "motion.ageRange", "motion.approvalPurpose", "motion.logs", "motion.purchases", "motion.storeNotices",
    "motion.recording", "motion.backups", "motion.teens", "motion.minorPurchases", "motion.approval", "motion.approvalCopy",
    "motion.receipt", "motion.session", "motion.backupPeriod", "motion.unapproved", "motion.approvalCopyPeriod",
    "motion.trialRecord", "motion.providers",
  ],
  "privacy/lifeos": [
    "lifeos.ageTitle", "lifeos.age",
  ],
  "privacy/braavolabs": [
    "braavolabs.ageTitle", "braavolabs.age",
  ],
  "delete-account/motion": [
    "deletion.inApp", "deletion.data", "motion.backups", "motion.receipt",
  ],
};
const DOC: Partial<Record<PageName, LegalDocKey>> = {
  terms: "terms", motion: "privacy-motion", lifeos: "privacy-lifeos", braavolabs: "privacy-braavolabs", deletion: "delete-motion",
};

const MOCKED = ["@/data/privacy-notice-switch", "@/data/legal-places", "@/data/legal-steps", "@/data/privacy-notice", "@/lib/legal-text"];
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
function switchOn(steps: LegalSteps, version: string | null = FIRST, places: { line1: Record<Locale, string> | null } = { line1: PLACE }, live = true) {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(`${TODAY}T12:00:00Z`) });
  vi.doMock("@/data/privacy-notice-switch", () => ({ PRIVACY_NOTICE_LIVE: live, NEXT_NOTICE_VERSION: version }));
  vi.doMock("@/data/legal-places", () => ({ LEGAL_PLACES: places }));
  vi.doMock("@/data/legal-steps", () => ({ LEGAL_STEP_NAMES, LEGAL_STEPS: steps }));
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
const withText = parts.flatMap((part) => (part.text ? [{ ...part, text: part.text }] : []));

describe("off", () => {
  it("the switch, the version, the places and the days are empty", () => {
    expect(PRIVACY_NOTICE_LIVE).toBe(false);
    expect(NEXT_NOTICE_VERSION).toBeNull();
    expect(LEGAL_PLACES).toEqual({ line1: null });
    expect(LEGAL_STEPS).toEqual(NO_STEPS);
  });

  it.each([["closed", "0"], ["open", "1"]])("every page is the page without the next texts, form %s", async (_name, open) => {
    vi.stubEnv("LEADS_ENABLED", open);
    const now = await render();
    vi.resetModules();
    vi.doMock("@/data/privacy-notice", async (original) => ({ ...(await original<object>()), PRIVACY_NOTICE: null }));
    vi.doMock("@/lib/legal-text", () => ({
      accountName: (_locale: string, published: string) => published,
      accountSubject: (published: string) => published,
      nextText: (_id: string, _locale: string, published: string) => published,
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
    const fixture = path.join(root, "tests/fixtures/legal-pages-text.json");
    const now = await render(PINNED);
    const seen = Object.fromEntries(PINNED.map((name) => [name, Object.fromEntries(SUPPORTED_LOCALES.map((locale) => [
      locale,
      createHash("sha256").update(now[name][locale].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()).digest("hex"),
    ]))]));
    if (process.env.WRITE_LEGAL_FIXTURE === "1" && !existsSync(fixture)) writeFileSync(fixture, `${JSON.stringify(seen, null, 2)}\n`);
    expect(seen).toEqual(JSON.parse(readFileSync(fixture, "utf8")));
  }, 60_000);

  it("days and places alone show nothing", async () => {
    const now = await render(["terms", "motion", "braavolabs"]);
    vi.useRealTimers();
    switchOn(ALL_STEPS, FIRST, { line1: PLACE }, false);
    expect(await render(["terms", "motion", "braavolabs"])).toEqual(now);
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
    ["a step that only a note names", (l: LegalText) => { for (const part of Object.values(l.paragraphs).flat()) { delete part.when; delete part.unless; } }, "receipt: used by no paragraph"],
  ])("refuse %s", (_name, make, problem) => {
    expect(change(make)).toContain(problem);
  });

  it("every paragraph is used, each on its page and in its place", () => {
    for (const [file, ids] of Object.entries(ORDER)) {
      expect([...read(`src/app/[locale]/${file}/page.tsx`).matchAll(/nextText\("([\w.]+)"/g)].map((match) => match[1]), file).toEqual(ids);
    }
    expect([...new Set(Object.values(ORDER).flat())].sort()).toEqual(Object.keys(LEGAL_TEXT.paragraphs).sort());
  });
});

describe("the day", () => {
  const places = { line1: PLACE };
  const problems = (version: string | null, steps: Partial<LegalSteps> = {}, filled: { line1: Record<Locale, string> | null } = places) =>
    legalDayProblems(version, { ...NO_STEPS, ...steps }, filled, TODAY);

  it("is accepted when it has come and the place is filled", () => {
    expect(problems(FIRST)).toEqual([]);
    expect(problems(FIRST, { receipt: LATER, mailbox: FIRST })).toEqual([]);
  });

  it.each([
    ["no version", null, {}, places, "the version has no day"],
    ["a version that is no day", "2099-02-30", {}, places, "version: not a day: 2099-02-30"],
    ["a version still to come", "2099-01-11", {}, places, "version: still to come: 2099-01-11"],
    ["a step still to come", FIRST, { receipt: "2099-01-11" }, places, "receipt: still to come: 2099-01-11"],
    ["a new sentence in a notice that was already read", FIRST, { mailbox: LATER }, places, `mailbox: the notice needs a version of ${LATER} or later`],
    ["an unfilled line", FIRST, {}, { line1: null }, "line1: empty"],
    ["a place without one language", FIRST, {}, { line1: { ...PLACE, ko: "" } }, "line1 ko: missing"],
  ])("refuses %s", (_name, version, steps, filled, problem) => {
    expect(problems(version, steps, filled)).toEqual([problem]);
  });

  it("refuses a version that is not after the published ones", () => {
    const { date } = LEGAL_VERSIONS.terms.current;
    expect(problems(date)).toContain(`version: not after ${date}, the version of terms`);
  });

  it.each(NAMES.filter((name) => !["support", "privacy", "burunfarki"].includes(name)))("the page %s stops the build when a line is not filled", async (name) => {
    switchOn(NO_STEPS, FIRST, { line1: null });
    await expect(render([name])).rejects.toThrow(/not ready/);
  }, 60_000);
});

describe("on", () => {
  let pages: Record<PageName, Record<string, string>>;
  beforeAll(async () => {
    vi.stubEnv("LEADS_ENABLED", "1");
    vi.stubEnv("REQUEST_GATE_ENABLED", "1");
    vi.stubEnv("ALTCHA_ENABLED", "1");
    vi.stubEnv("NEXT_PUBLIC_ATTRIBUTION_ENABLED", "1");
    vi.stubEnv("NEXT_PUBLIC_FIELD_SPEED_ENABLED", "1");
    switchOn(NO_STEPS);
    pages = await render();
  }, 120_000);

  it.each(SUPPORTED_LOCALES)("%s: every paragraph without a condition is on its page, none with one is", (locale) => {
    for (const { id, when, text } of withText) {
      expect(pages[pageOf(id)][locale].split(escaped(text[locale])).length - 1, `${id} ${when ?? ""}`).toBe(when ? 0 : 1);
    }
    // The two paragraphs the deletion page shares with the app privacy page.
    for (const id of ["motion.receipt", "motion.backups"] as const) {
      expect(pages.deletion[locale], id).toContain(escaped(LEGAL_TEXT.paragraphs[id].find(({ when }) => !when)!.text![locale]));
    }
    for (const section of PRIVACY_NOTICE!.sections) {
      expect(pages.privacy[locale]).toContain(escaped(section.title[locale]));
      for (const paragraph of section.paragraphs) {
        expect(pages.privacy[locale].includes(escaped(noticeText(PRIVACY_NOTICE!, paragraph.text, locale))), section.id).toBe(paragraph.when !== "formClosed");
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

  // Together the steps cover every part with a condition; the three of the age paragraph are also read together below.
  it.each(LEGAL_STEP_NAMES)("the step %s shows its own paragraphs from its day and no others", async (step) => {
    const inNotice = PRIVACY_NOTICE!.sections.flatMap(({ paragraphs }) => paragraphs.flatMap(({ later }) => later ?? [])).filter((sentence) => sentence.step === step);
    const own = withText.filter(({ when, unless }) => when?.includes(step) || unless?.includes(step));
    expect(own.length + inNotice.length).toBeGreaterThan(0);
    const names = [...new Set<PageName>([...own.map(({ id }) => pageOf(id)), ...(inNotice.length > 0 ? ["privacy" as const] : [])])];
    vi.stubEnv("NEXT_PUBLIC_ATTRIBUTION_ENABLED", "1");
    // A sentence of the notice asks for a notice of that day; the pages of the apps have their own versions.
    switchOn({ ...NO_STEPS, [step]: LATER }, inNotice.length > 0 ? LATER : FIRST);
    const now = await render(names);
    const deletion = step === "receipt" ? (await render(["deletion"])).deletion : null;
    const name = (locale: Locale, value: string) => escaped(step === "accountName" ? renamed(locale, value) : value);
    for (const locale of SUPPORTED_LOCALES) {
      for (const { id, when, unless, text } of withText.filter((part) => names.includes(pageOf(part.id)))) {
        const shown = (!when || when.every((one) => one === step)) && !unless?.every((one) => one === step);
        expect(now[pageOf(id)][locale].includes(name(locale, text[locale])), `${id} ${locale}`).toBe(shown);
      }
      for (const { text } of inNotice) expect(now.privacy[locale]).toContain(escaped(text[locale]));
      if (step === "receipt") {
        for (const { when, text } of LEGAL_TEXT.paragraphs["motion.receipt"]) expect(deletion![locale].includes(escaped(text![locale]))).toBe(Boolean(when));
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
    for (const { id, when } of withText) {
      for (const step of when ?? []) {
        const doc = DOC[pageOf(id)]!;
        expect(LEGAL_TEXT.notes.some((note) => note.step === step && note.docs.includes(doc)), `${id} ${step}`).toBe(true);
      }
    }
  });

  it("all steps: every later paragraph is shown, every one it replaces is gone, and one name of the account is left", async () => {
    switchOn(ALL_STEPS);
    const now = await render();
    for (const locale of SUPPORTED_LOCALES) {
      for (const { id, unless, text } of withText) {
        expect(now[pageOf(id)][locale].includes(escaped(renamed(locale, text[locale]))), `${id} ${locale}`).toBe(!unless);
      }
      for (const name of NAMES) {
        // The list of earlier versions keeps the words of its day.
        const text = now[name][locale].replace(/<details class="mt-4">[\s\S]*?<\/details>/g, "");
        for (const [pattern] of LEGAL_TEXT.accountName.rules[locale]) expect(text, `${name} ${locale}`).not.toMatch(new RegExp(pattern));
        expect(text, `${name} ${locale}`).not.toContain(LEGAL_TEXT.accountName.subject[0]);
      }
    }
  }, 120_000);
});

describe("the notice says what the code does", () => {
  const notice = PRIVACY_NOTICE!;
  const section = (id: string) => notice.sections.find((one) => one.id === id)!;
  const full = (id: string, locale: Locale) => section(id).paragraphs.map((one) => noticeParagraph(notice, one, locale, NO_STEPS)).join("\n");

  it.each(SUPPORTED_LOCALES)("%s: names every cookie and every stored value, and no cookie the code does not have", (locale) => {
    const browser = section("browser").paragraphs;
    const always = browser.filter(({ when }) => !when).map(({ text }) => text[locale]).join("\n");
    for (const name of ["NEXT_LOCALE", THEME_STORAGE_KEY, "yula.links.locale"]) expect(always).toContain(name);
    const visits = browser.filter(({ when }) => when === "eventsOn").map(({ text }) => text[locale]).join("\n");
    for (const name of [CHOICE_COOKIES.visits, SESSION_STORAGE_KEY, UTM_STORAGE_KEY]) expect(visits).toContain(name);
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
    expect(named).toEqual(["host", "database", "mailSender", "mailbox", "consentService", "backup", "backupDays"]);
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
