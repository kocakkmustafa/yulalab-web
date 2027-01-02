import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { PrivacyNoticeSections } from "@/components/legal/PrivacyNoticeSections";
import { LEGAL_COMPANY_NAMES } from "@/data/legal-recipients";
import { NEXT_RECIPIENTS, PRIVACY_PERIODS } from "@/data/privacy-facts";
import { LEGAL_STEP_NAMES, type LegalSteps } from "@/data/legal-steps";
import { NOTICE_CONDITIONS, PRIVACY_NOTICE, type PrivacyNotice } from "@/data/privacy-notice";
import { PRIVACY_NOTICE_LIVE } from "@/data/privacy-notice-switch";
import { SUPPORTED_LOCALES, type Locale } from "@/i18n/locales";
import { livePrivacyNotice, noticeParagraph, noticeText, OPENING_KEYS, privacyNoticeProblems, type NoticeState } from "@/lib/privacy-notice";

/**
 * YL-073: the check a next privacy notice has to pass before it can be shown. Most cases use a made-up text; the text of
 * the repository passes the same check, and tests/legal-text.test.tsx reads it next to the code.
 */
const VERSION = "2099-01-01";
const names = [...Object.keys(PRIVACY_PERIODS), ...Object.keys(NEXT_RECIPIENTS)];
const companyValues = LEGAL_COMPANY_NAMES.map((name) => `${name}Company`);
const each = (make: (locale: Locale) => string) =>
  Object.fromEntries(SUPPORTED_LOCALES.map((locale) => [locale, make(locale)])) as Record<Locale, string>;
/** Without the digits of es-419: the check compares the numbers of the languages. */
const word = (locale: Locale) => locale.replace(/[^A-Za-z]/g, "");
const sample = (): PrivacyNotice => ({
  version: VERSION,
  values: { ...PRIVACY_PERIODS, ...NEXT_RECIPIENTS },
  companies: Object.fromEntries(LEGAL_COMPANY_NAMES.map((name) => [name, { usa: each((locale) => `One (${word(locale)})`), ireland: each((locale) => `Two (${word(locale)})`) }])) as PrivacyNotice["companies"],
  sections: [{
    id: "test",
    title: each((locale) => `Test ${word(locale)}`),
    paragraphs: [
      { text: each((locale) => `${word(locale)} 11 ${[...names, ...companyValues].map((name) => `{${name}}`).join(" ")}`) },
      { when: "formOpen", text: each((locale) => `${word(locale)} open`) },
      { when: "formClosed", text: each((locale) => `${word(locale)} closed`) },
    ],
  }, {
    id: "rights",
    title: each((locale) => `Rights ${word(locale)}`),
    paragraphs: [{ text: each((locale) => `${word(locale)} 30 gün, 60 gün, ${locale === "en" ? "Turkish Personal Data Protection Board" : "Kişisel Verileri Koruma Kurulu"}`) }],
  }],
});
const problems = (change: (notice: PrivacyNotice) => void, version: string | null = VERSION) => {
  const notice = structuredClone(sample());
  change(notice);
  return privacyNoticeProblems(notice, version);
};
const state: NoticeState = { formOpen: false, formClosed: true, gateOn: false, altchaOn: false, eventsOn: false, speedOn: false, openingOn: false };

describe("the check of a notice", () => {
  it("accepts a text that is the same in all languages and has the values of the code", () => {
    expect(problems(() => {})).toEqual([]);
  });

  it.each(Object.keys(PRIVACY_PERIODS))("refuses another period than the code: %s", (name) => {
    expect(problems((notice) => { (notice.values as Record<string, unknown>)[name] = 999; })).toHaveLength(1);
  });

  it.each(Object.keys(NEXT_RECIPIENTS))("refuses another recipient than the code: %s", (name) => {
    expect(problems((notice) => { (notice.values as Record<string, unknown>)[name] = "Somebody"; })).toHaveLength(1);
  });

  it("refuses a value that is never mentioned", () => {
    expect(problems((notice) => {
      for (const locale of SUPPORTED_LOCALES) {
        const text = notice.sections[0].paragraphs[0].text;
        text[locale] = text[locale].replace("{openRequestDays}", "");
      }
    })).toEqual(["openRequestDays: never mentioned"]);
  });

  it.each([
    ["a missing language", (n: PrivacyNotice) => { delete (n.sections[0].paragraphs[1].text as Partial<Record<Locale, string>>).ar; }],
    ["an empty language", (n: PrivacyNotice) => { n.sections[0].title.ja = " "; }],
    ["a language without one value", (n: PrivacyNotice) => { const t = n.sections[0].paragraphs[0].text; t.pl = t.pl.replace("{contactDays}", "180"); }],
    ["a language with another number", (n: PrivacyNotice) => { const t = n.sections[0].paragraphs[0].text; t.de = t.de.replace("11", "12"); }],
    ["English left in another language", (n: PrivacyNotice) => { for (const l of ["en", "fr"] as const) n.sections[0].paragraphs[1].text[l] = "This sentence was never translated into French."; }],
    ["an open bracket", (n: PrivacyNotice) => { n.sections[0].paragraphs[1].text.tr += " [Made-up open point.]"; }],
    ["an open bracket of another script", (n: PrivacyNotice) => { n.sections[0].paragraphs[1].text.ja += "【未定】"; }],
    ["no way to complain", (n: PrivacyNotice) => { n.sections = n.sections.slice(0, 1); }],
    ["a way to complain that is not always shown", (n: PrivacyNotice) => { (n.sections[1].paragraphs[0] as { when?: string }).when = "formOpen"; }],
    ["one language without the authority", (n: PrivacyNotice) => { const t = n.sections[1].paragraphs[0].text; t.ko = t.ko.replace("Kişisel Verileri Koruma Kurulu", ""); }],
    ["a way to complain without its period", (n: PrivacyNotice) => { for (const l of SUPPORTED_LOCALES) n.sections[1].paragraphs[0].text[l] = n.sections[1].paragraphs[0].text[l].replace("60 gün", "gün"); }],
    ["a company that one language does not name", (n: PrivacyNotice) => { n.companies.mailbox.ireland.hi = ""; }],
    ["a company value nobody knows", (n: PrivacyNotice) => { const t = n.sections[0].paragraphs[1].text; for (const l of SUPPORTED_LOCALES) t[l] += " {hostCompany}"; }],
    ["a version that is not a date", (n: PrivacyNotice) => { n.version = "soon"; }],
  ])("refuses %s", (_name, change) => {
    expect(problems(change).length).toBeGreaterThan(0);
  });

  it("reads the digits of other scripts as the same number", () => {
    expect(problems((notice) => {
      const text = notice.sections[0].paragraphs[0].text;
      text.ar = text.ar.replace("11", "١١");
      text.hi = text.hi.replace("11", "११");
    })).toEqual([]);
  });

  it("refuses a date that is not the date of the switch", () => {
    expect(problems(() => {}, "2098-01-01")).toHaveLength(1);
  });
});

describe("the switch", () => {
  it("off: no notice, whatever lies in the file", () => {
    expect(livePrivacyNotice(false, sample(), VERSION)).toBeNull();
    expect(livePrivacyNotice()).toBe(PRIVACY_NOTICE_LIVE ? PRIVACY_NOTICE : null);
  });

  it("on without a text or with a wrong one stops the build", () => {
    expect(() => livePrivacyNotice(true, null, null)).toThrow("there is no text");
    expect(() => livePrivacyNotice(true, sample(), null)).toThrow("is not the switch's version null");
    const open = sample();
    open.sections[0].paragraphs[1].text.en += " [Made-up open point.]";
    expect(() => livePrivacyNotice(true, open, VERSION)).toThrow("test 1 en: an open mark");
  });

  it("on together with the opening of the home page: what that keeps in the tab is named in every language", () => {
    const said = (locale: Locale) => `${word(locale)} ${OPENING_KEYS.join(" ")}`;
    const withOpening = (text: Record<Locale, string>) => {
      const notice = sample();
      (notice.sections[0].paragraphs as object[]).push({ when: "openingOn", text });
      return privacyNoticeProblems(notice, VERSION, true);
    };
    expect(() => livePrivacyNotice(true, sample(), VERSION, true)).toThrow(`the opening is on: ${OPENING_KEYS[0]} is not named in every language`);
    expect(livePrivacyNotice(true, sample(), VERSION, false)).not.toBeNull();
    expect(withOpening(each(said))).toEqual([]);
    expect(withOpening({ ...each(said), ko: said("ko").replace(OPENING_KEYS[1], "v1") })).toEqual([`the opening is on: ${OPENING_KEYS[1]} is not named in every language`]);
  });

  it("the text in the repository passes the same check", () => {
    expect(PRIVACY_NOTICE).not.toBeNull();
    expect(privacyNoticeProblems({ ...PRIVACY_NOTICE!, version: VERSION }, VERSION, true)).toEqual([]);
  });

  it("refuses an unknown step and an unfinished later sentence", () => {
    const later = (step: string, text: Record<Locale, string>) => problems((notice) => {
      (notice.sections[0].paragraphs[1] as { later: unknown }).later = [{ step, text }];
    });
    expect(later("mailbox", each((locale) => `${word(locale)} later`))).toEqual([]);
    expect(later("someday", each((locale) => `${word(locale)} later`))).toEqual(["test 1: unknown step someday"]);
    expect(later("mailbox", { ...each((locale) => `${word(locale)} later`), hi: "" })).toEqual(["test 1 mailbox hi: missing"]);
    expect(problems((notice) => {
      (notice.sections[0].paragraphs[1] as { later: unknown }).later = [{ step: "mailbox", when: "someday", text: each((locale) => `${word(locale)} later`) }];
    })).toEqual(["test 1 mailbox: unknown condition"]);
  });

  it("the provider's own copies of the database: at the end of the paragraph on the database, from the day of the step and only with the form open", () => {
    const paragraph = PRIVACY_NOTICE!.sections.find(({ id }) => id === "recipients")!.paragraphs[1];
    expect(paragraph.text.en).toMatch(/^Database: \{database\}/);
    const [{ step, when, text }, ...others] = paragraph.later!;
    expect([step, when, others]).toEqual(["databaseCopies", "formOpen", []]);
    // The approved words.
    expect(text.tr).toBe("Supabase her gün veritabanının bir yedeğini alır ve son 7 günün yedeklerini saklar. Veritabanından silinen bir kayıt bu yedeklerde yaklaşık 7 gün daha kalabilir.");
    expect(text.en).toBe("Supabase makes a backup of the database every day and keeps the backups of the last 7 days. A record deleted from the database can remain in these backups for about 7 more days.");
    const none = Object.fromEntries(LEGAL_STEP_NAMES.map((name) => [name, null])) as LegalSteps;
    const on = { ...none, databaseCopies: VERSION };
    const open = { ...state, formOpen: true, formClosed: false };
    for (const locale of SUPPORTED_LOCALES) {
      const show = (steps: LegalSteps, now?: NoticeState) => noticeParagraph(PRIVACY_NOTICE!, paragraph, locale, steps, undefined, now);
      const without = noticeText(PRIVACY_NOTICE!, paragraph.text, locale);
      expect(show(on, open).startsWith(without)).toBe(true);
      expect(show(on, open).slice(without.length).trim(), locale).toBe(text[locale]);
      for (const other of [show(on, state), show(on), show(none, open)]) expect(other).toBe(without);
    }
  });

  it.each(NOTICE_CONDITIONS)("shows a paragraph for its own switch only: %s", (when) => {
    const notice = sample();
    notice.sections = [{ ...notice.sections[0], paragraphs: NOTICE_CONDITIONS.map((name) => ({ when: name, text: each(() => `<<${name}>>`) })) }];
    const off: NoticeState = { formOpen: false, formClosed: false, gateOn: false, altchaOn: false, eventsOn: false, speedOn: false, openingOn: false };
    const html = renderToStaticMarkup(<PrivacyNoticeSections notice={notice} locale="tr" state={{ ...off, [when]: true }} />);
    expect(html.match(/&lt;&lt;\w+&gt;&gt;/g)).toEqual([`&lt;&lt;${when}&gt;&gt;`]);
  });

  it("names the company that is chosen, and none while the choice is open", () => {
    const notice = sample();
    const { text } = notice.sections[0].paragraphs[0];
    expect(noticeText(notice, text, "pl", { mailSender: "usa", mailbox: "ireland" })).toMatch(/One \(pl\).*Two \(pl\)/);
    expect(() => noticeText(notice, text, "pl", { mailSender: "usa", mailbox: null })).toThrow("company mailbox: not chosen");
  });

  it("shows the paragraphs that are true, with the values filled in", () => {
    const notice = sample();
    const first = notice.sections[0].paragraphs[0].text;
    first.ko = first.ko.replace(/ \{\w+Company\}/g, "");
    const html = renderToStaticMarkup(<PrivacyNoticeSections notice={notice} locale="ko" state={state} />);
    expect(html).toContain("ko closed");
    expect(html).not.toContain("ko open");
    expect(html).toContain(String(PRIVACY_PERIODS.contactDays));
    expect(html).not.toMatch(/[{}]/);
  });
});
