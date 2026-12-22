import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { PrivacyNoticeSections } from "@/components/legal/PrivacyNoticeSections";
import { PRIVACY_PERIODS, PRIVACY_RECIPIENTS, type PrivacyValues } from "@/data/privacy-facts";
import { NOTICE_CONDITIONS, PRIVACY_NOTICE, type PrivacyNotice } from "@/data/privacy-notice";
import { NEXT_NOTICE_VERSION, PRIVACY_NOTICE_LIVE } from "@/data/privacy-notice-switch";
import { SUPPORTED_LOCALES, type Locale } from "@/i18n/locales";
import { livePrivacyNotice, privacyNoticeProblems, type NoticeState } from "@/lib/privacy-notice";

/**
 * YL-073: the check a next privacy notice has to pass before it can be shown. The text here is a test text, not a draft.
 * A draft and its check stay outside this public repository.
 */
const VERSION = "2099-01-01";
// YL-055: the target of the backup is not chosen yet either.
const OPEN = ["backup", "database"].map((name) => `${name}: the code names no recipient yet`);
const names = [...Object.keys(PRIVACY_PERIODS), ...Object.keys(PRIVACY_RECIPIENTS)];
const each = (make: (locale: Locale) => string) =>
  Object.fromEntries(SUPPORTED_LOCALES.map((locale) => [locale, make(locale)])) as Record<Locale, string>;
/** Without the digits of es-419: the check compares the numbers of the languages. */
const word = (locale: Locale) => locale.replace(/[^A-Za-z]/g, "");
const sample = (): PrivacyNotice => ({
  version: VERSION,
  values: { ...PRIVACY_PERIODS, ...PRIVACY_RECIPIENTS, backup: "Example", database: "Example" } as PrivacyValues,
  sections: [{
    id: "test",
    title: each((locale) => `Test ${word(locale)}`),
    paragraphs: [
      { text: each((locale) => `${word(locale)} 11 ${names.map((name) => `{${name}}`).join(" ")}`) },
      { when: "formOpen", text: each((locale) => `${word(locale)} open`) },
      { when: "formClosed", text: each((locale) => `${word(locale)} closed`) },
    ],
  }],
});
const problems = (change: (notice: PrivacyNotice) => void, version: string | null = VERSION) => {
  const notice = structuredClone(sample());
  change(notice);
  return privacyNoticeProblems(notice, version).filter((problem) => !OPEN.includes(problem));
};
const state: NoticeState = { formOpen: false, formClosed: true, gateOn: false, altchaOn: false, eventsOn: false, speedOn: false };

describe("the check of a notice", () => {
  it("accepts a text that is the same in all languages and has the values of the code", () => {
    expect(problems(() => {})).toEqual([]);
  });

  it("refuses a notice while the code names no recipient of the database or of the backup", () => {
    expect(privacyNoticeProblems(sample(), VERSION)).toEqual(OPEN);
  });

  it.each(Object.keys(PRIVACY_PERIODS))("refuses another period than the code: %s", (name) => {
    expect(problems((notice) => { (notice.values as Record<string, unknown>)[name] = 999; })).toHaveLength(1);
  });

  it.each(["host", "mailSender", "mailbox", "consentService"])("refuses another recipient than the code: %s", (name) => {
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
    expect(() => livePrivacyNotice(true, sample(), VERSION)).toThrow(OPEN.join("\n"));
    const open = sample();
    open.sections[0].paragraphs[1].text.en += " [Made-up open point.]";
    expect(() => livePrivacyNotice(true, open, VERSION)).toThrow("test 1 en: an open mark");
  });

  it("an approved text in the repository passes the same check", () => {
    if (PRIVACY_NOTICE) expect(privacyNoticeProblems(PRIVACY_NOTICE, NEXT_NOTICE_VERSION)).toEqual([]);
    else expect(PRIVACY_NOTICE_LIVE).toBe(false);
  });

  it.each(NOTICE_CONDITIONS)("shows a paragraph for its own switch only: %s", (when) => {
    const notice = sample();
    notice.sections = [{ ...notice.sections[0], paragraphs: NOTICE_CONDITIONS.map((name) => ({ when: name, text: each(() => `<<${name}>>`) })) }];
    const off: NoticeState = { formOpen: false, formClosed: false, gateOn: false, altchaOn: false, eventsOn: false, speedOn: false };
    const html = renderToStaticMarkup(<PrivacyNoticeSections notice={notice} locale="tr" state={{ ...off, [when]: true }} />);
    expect(html.match(/&lt;&lt;\w+&gt;&gt;/g)).toEqual([`&lt;&lt;${when}&gt;&gt;`]);
  });

  it("shows the paragraphs that are true, with the values filled in", () => {
    const html = renderToStaticMarkup(<PrivacyNoticeSections notice={sample()} locale="ko" state={state} />);
    expect(html).toContain("ko closed");
    expect(html).not.toContain("ko open");
    expect(html).toContain(String(PRIVACY_PERIODS.contactDays));
    expect(html).not.toMatch(/[{}]/);
  });
});
