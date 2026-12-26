import "./helpers/sender-sendgrid";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { HOST_MOVE_DAY } from "@/data/host-move";
import texts from "@/data/host-text.json";
import { LEGAL_COMPANY_CHOICES, LEGAL_COMPANY_NAMES, LEGAL_RECIPIENT_NAMES } from "@/data/legal-recipients";
import { LEGAL_STEP_AFTER, LEGAL_STEP_NAMES } from "@/data/legal-steps";
import { LEGAL_VERSIONS, type LegalDocKey } from "@/data/legal-versions";
import { TERMS_NOTICE_DAYS } from "@/data/terms-starts";
import { SUPPORTED_LOCALES, type Locale } from "@/i18n/locales";
import { languageProblems } from "@/lib/all-languages";
import { hostDayProblems, withHostMove } from "@/lib/host-text";

vi.mock("next-intl/server", async () => {
  const { createTranslator } = await import("next-intl");
  return {
    setRequestLocale: vi.fn(),
    getTranslations: async ({ locale, namespace }: { locale: string; namespace: string }) => createTranslator({ locale, namespace, messages: MESSAGES[locale] }),
  };
});
vi.mock("@/i18n/navigation", () => ({ Link: "a" }));

/**
 * YL-MOVE1: who hosts the site, behind a day of its own.
 *  no day          the pages are the published ones;
 *  the day         /privacy and the Motion page name the next host, nobody names the one before, nothing else changes;
 *  the next texts  they name the host themselves, so with them on the sentences of the day are gone: nothing stands twice.
 * The day is made up, so the result does not change when the real one is written down.
 */
const DAY = "2026-12-18";
const FIRST = "2099-01-05";
const root = path.resolve(import.meta.dirname, "..");
const json = (rel: string) => JSON.parse(readFileSync(path.join(root, rel), "utf8"));
const MESSAGES = Object.fromEntries(SUPPORTED_LOCALES.map((locale) => [locale, json(`messages/${locale}.json`)]));
const each = <T,>(make: (locale: Locale) => T) => Object.fromEntries(SUPPORTED_LOCALES.map((locale) => [locale, make(locale)])) as Record<Locale, T>;
const every = <T,>(list: readonly string[], value: T) => Object.fromEntries(list.map((name) => [name, value]));

type PageModule = { default: (props: { params: Promise<{ locale: string }> }) => Promise<ReactElement> };
const PAGES = {
  privacy: () => import("@/app/[locale]/privacy/page"),
  motion: () => import("@/app/[locale]/privacy/motion/page"),
  lifeos: () => import("@/app/[locale]/privacy/lifeos/page"),
  braavolabs: () => import("@/app/[locale]/privacy/braavolabs/page"),
  deletion: () => import("@/app/[locale]/delete-account/motion/page"),
  lifeosDeletion: () => import("@/app/[locale]/delete-account/lifeos/page"),
  terms: () => import("@/app/[locale]/terms/page"),
};
type Name = keyof typeof PAGES;
const OTHERS: Name[] = ["lifeos", "braavolabs", "lifeosDeletion", "terms"];

/** One page in every language, with this day of the move and with or without the next texts. */
async function render(name: Name, day: string | null, notice = false): Promise<Record<Locale, string>> {
  vi.resetModules();
  vi.doMock("@/data/host-move", () => ({ HOST_MOVE_DAY: day }));
  vi.doMock("@/data/privacy-notice-switch", () => ({ PRIVACY_NOTICE_LIVE: notice, NEXT_NOTICE_VERSION: notice ? FIRST : null }));
  if (notice) {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(`${FIRST}T12:00:00Z`) });
    vi.doMock("@/data/legal-recipients", () => ({
      LEGAL_COMPANY_CHOICES, LEGAL_COMPANY_NAMES, LEGAL_COMPANIES: { mailSender: "usa", mailbox: "ireland" }, LEGAL_RECIPIENT_NAMES, LEGAL_RECIPIENTS: every(LEGAL_RECIPIENT_NAMES, FIRST),
    }));
    vi.doMock("@/data/legal-places", () => ({ LEGAL_PLACES: { line1: each((locale) => `Made-up place ${locale.replace(/[^A-Za-z]/g, "")}`) } }));
    vi.doMock("@/data/legal-steps", () => ({ LEGAL_STEP_AFTER, LEGAL_STEP_NAMES, LEGAL_STEPS: every(LEGAL_STEP_NAMES, null), LEGAL_TEXT_DAY: FIRST }));
    vi.doMock("@/data/terms-starts", () => ({ TERMS_NOTICE_DAYS, TERMS_STARTS: [{ day: FIRST, told: FIRST, from: "2099-02-10" }] }));
  }
  const page = (await PAGES[name]()) as unknown as PageModule;
  const out = {} as Record<Locale, string>;
  for (const locale of SUPPORTED_LOCALES) {
    out[locale] = renderToStaticMarkup(
      <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>{await page.default({ params: Promise.resolve({ locale }) })}</NextIntlClientProvider>,
    );
  }
  return out;
}
afterEach(() => {
  for (const name of ["host-move", "privacy-notice-switch", "legal-recipients", "legal-places", "legal-steps", "terms-starts"]) vi.doUnmock(`@/data/${name}`);
  vi.resetModules();
  vi.useRealTimers();
});

const escaped = (value: string) => renderToStaticMarkup(<>{value}</>);
const count = (html: string, value: string) => html.split(value).length - 1;
const BOX = /<aside[\s\S]*?<\/aside>/;

const { periods, deletionPeriods, ...hostTexts } = texts;
const listed = (html: string, value: string) => count(html, `<li>${escaped(value)}</li>`);

describe("the texts", () => {
  it("the periods that go: the same numbers in every language, the ones of the text before, and no company", () => {
    for (const [text, numbers] of [[periods, [30, 30, 60, 90, 120]], [deletionPeriods, [30, 90, 120]]] as const) {
      expect(languageProblems("periods", text)).toEqual([]);
      for (const locale of SUPPORTED_LOCALES) {
        // "10代" is the Japanese word for teenagers.
        expect((text[locale].replace("10代", "").match(/\p{Nd}+/gu) ?? []).map(Number), locale).toEqual(numbers);
        expect(text[locale], locale).not.toMatch(/netlify|cloudflare/i);
      }
    }
  });

  it.each(Object.entries(hostTexts))("%s: whole in every language, names the company and never the one before", (name, text) => {
    expect(languageProblems(name, text)).toEqual([]);
    for (const locale of SUPPORTED_LOCALES) {
      expect(count(text[locale], "Cloudflare, Inc."), locale).toBe(1);
      expect(text[locale], locale).not.toMatch(/netlify/i);
      // No period is promised.
      expect(text[locale], locale).not.toMatch(/\p{Nd}/u);
    }
  });

  it("the Motion sentence is the published one with the other company, word for word", () => {
    const source = readFileSync(path.join(root, "src/app/[locale]/privacy/motion/page.tsx"), "utf8");
    const [, tr, en] = /hostProviders\(locale, text\(locale, "([^"]+)", "([^"]+)"\)\)/.exec(source)!;
    for (const locale of SUPPORTED_LOCALES) {
      const published: string = locale === "tr" ? tr : locale === "en" ? en : json(`messages/content-${locale}.json`)[en];
      expect(count(published, "Netlify"), locale).toBe(2);
      expect(texts.motion[locale], locale).toBe(published.replaceAll("Netlify", "Cloudflare"));
    }
  });
});

describe("the day", () => {
  const published = LEGAL_VERSIONS["privacy-motion"];

  it("of the repository is none, or a right one", () => {
    if (HOST_MOVE_DAY !== null) expect(hostDayProblems(HOST_MOVE_DAY, published.current.date)).toEqual([]);
    else expect(withHostMove("privacy-motion", published)).toBe(published);
  });

  it.each([
    ["2026-13-01", "not a day: 2026-13-01"],
    ["2026-02-30", "not a day: 2026-02-30"],
    ["18.12.2026", "not a day: 18.12.2026"],
    ["", "not a day: "],
    ["2026-12-21", "still to come: 2026-12-21"],
    ["2026-12-17", "not after 2026-12-17, the version of privacy-motion"],
  ])("%s is refused", (day, problem) => {
    expect(hostDayProblems(day, "2026-12-17", "2026-12-20")).toEqual([problem]);
  });

  it("is right on the day itself", () => {
    expect(hostDayProblems("2026-12-20", "2026-12-17", "2026-12-20")).toEqual([]);
  });

  it("stops the build when it is not right", async () => {
    expect(() => withHostMove("privacy-motion", published, "2999-01-01")).toThrow("still to come: 2999-01-01");
    await expect(render("motion", "2999-01-01")).rejects.toThrow("The day of the move is not right");
    await expect(render("privacy", "2999-01-01")).rejects.toThrow("The day of the move is not right");
  });

  it("changes the versions of two pages only, and comes after the newest version of both", () => {
    for (const doc of Object.keys(LEGAL_VERSIONS) as LegalDocKey[]) {
      if (doc === "privacy-motion" || doc === "delete-motion") expect(LEGAL_VERSIONS[doc].current.date <= published.current.date, doc).toBe(true);
      else expect(withHostMove(doc, LEGAL_VERSIONS[doc], DAY)).toBe(LEGAL_VERSIONS[doc]);
    }
  });
});

describe("the next texts off", () => {
  it("/privacy: one sentence more and the day as its version, nothing else", async () => {
    const [off, on] = [await render("privacy", null), await render("privacy", DAY)];
    for (const locale of SUPPORTED_LOCALES) {
      expect(off[locale], locale).not.toMatch(/data-site-host|cloudflare/i);
      const [paragraph] = /<p [^>]*data-site-host="true"[^>]*>[^<]*<\/p>/.exec(on[locale])!;
      expect(paragraph.replace(/<[^>]+>/g, ""), locale).toBe(escaped(texts.site[locale]));
      expect(count(on[locale], "Cloudflare"), locale).toBe(1);
      expect(on[locale].replace(paragraph, "").replace(DAY, "2026-10-20"), locale).toBe(off[locale]);
    }
  }, 60_000);

  it("the Motion page: the other company, the day, a dated entry, and the version before in the list", async () => {
    const [off, on] = [await render("motion", null), await render("motion", DAY)];
    for (const locale of SUPPORTED_LOCALES) {
      const [box] = BOX.exec(on[locale])!;
      expect(box, locale).toContain(`dateTime="${DAY}"`);
      expect([listed(box, texts.change[locale]), listed(box, periods[locale])], locale).toEqual([1, 1]);
      expect(box, locale).toContain('dateTime="2026-12-17"');
      expect(on[locale], locale).not.toMatch(/netlify/i);
      const rest = (html: string) => html.replace(BOX, "");
      expect(count(rest(on[locale]), escaped(texts.motion[locale])), locale).toBe(1);
      expect(rest(on[locale]).replaceAll("Cloudflare", "Netlify").replaceAll(DAY, "2026-12-17"), locale).toBe(rest(off[locale]));
    }
  }, 60_000);

  it("the deletion page: the day and a dated entry on the periods that went, nothing else", async () => {
    const [off, on] = [await render("deletion", null), await render("deletion", DAY)];
    for (const locale of SUPPORTED_LOCALES) {
      const [box] = BOX.exec(on[locale])!;
      expect(listed(box, deletionPeriods[locale]), locale).toBe(1);
      expect([...box.matchAll(/dateTime="([^"]+)"/g)].map(([, day]) => day).slice(0, 3), locale).toEqual([DAY, "2026-12-11", "2026-12-02"]);
      expect(on[locale].replace(BOX, "").replaceAll(DAY, "2026-12-11"), locale).toBe(off[locale].replace(BOX, ""));
    }
  }, 60_000);

  it.each(OTHERS)("the page %s does not change", async (name) => {
    expect(await render(name, DAY)).toEqual(await render(name, null));
  }, 60_000);

  it("the record of a form names the version the page shows", async () => {
    vi.resetModules();
    vi.doMock("@/data/host-move", () => ({ HOST_MOVE_DAY: DAY }));
    vi.doMock("@/data/privacy-notice-switch", () => ({ PRIVACY_NOTICE_LIVE: false, NEXT_NOTICE_VERSION: null }));
    expect((await import("@/lib/consent")).CURRENT_NOTICE_VERSION).toBe(DAY);
    expect((await import("@/data/privacy-facts")).PRIVACY_RECIPIENTS.host).toBe("Cloudflare");
  });
});

describe("the next texts on after the day", () => {
  it("/privacy is the page of the next texts, without the sentence of the day", async () => {
    expect(await render("privacy", DAY, true)).toEqual(await render("privacy", null, true));
  }, 60_000);

  it("the Motion page differs in the list of earlier versions only", async () => {
    const [without, on] = [await render("motion", null, true), await render("motion", DAY, true)];
    for (const locale of SUPPORTED_LOCALES) {
      expect(on[locale], locale).not.toMatch(/netlify/i);
      expect(on[locale].replace(BOX, ""), locale).toBe(without[locale].replace(BOX, ""));
      const [box] = BOX.exec(on[locale])!;
      const days = [...box.matchAll(/dateTime="([^"]+)"/g)].map(([, day]) => day);
      expect(days.slice(0, 3), locale).toEqual([FIRST, DAY, "2026-12-17"]);
      expect(count(box, escaped(texts.change[locale === "tr" ? "tr" : "en"])), locale).toBe(1);
    }
  }, 60_000);

  it("the deletion page differs in the list of earlier versions only", async () => {
    const [without, on] = [await render("deletion", null, true), await render("deletion", DAY, true)];
    for (const locale of SUPPORTED_LOCALES) {
      expect(on[locale].replace(BOX, ""), locale).toBe(without[locale].replace(BOX, ""));
      const [box] = BOX.exec(on[locale])!;
      expect([...box.matchAll(/dateTime="([^"]+)"/g)].map(([, day]) => day).slice(0, 3), locale).toEqual([FIRST, DAY, "2026-12-11"]);
      expect(count(box, escaped(deletionPeriods[locale === "tr" ? "tr" : "en"])), locale).toBe(1);
    }
  }, 60_000);

  it("the next texts cannot begin on the day of the move or before it", async () => {
    vi.resetModules();
    vi.doMock("@/data/host-move", () => ({ HOST_MOVE_DAY: DAY }));
    const { legalDayProblems } = await import("@/lib/legal-text");
    expect(legalDayProblems(DAY, undefined, {}, FIRST, [], DAY)).toContain(`first day: not after ${DAY}, the version of privacy-motion`);
  });
});
