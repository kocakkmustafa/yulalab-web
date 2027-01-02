import { NextIntlClientProvider } from "next-intl";
import { readFileSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/data/mail-provider-switch", () => ({ MAIL_PROVIDER: "ses" }));

import { AccountDeletionRequestForm } from "@/components/legal/AccountDeletionRequestForm";
import { LEGAL_STEPS } from "@/data/legal-steps";
import type { LegalCompanies, LegalCompanyChoice } from "@/data/legal-recipients";
import type { MailProvider } from "@/data/mail-provider-switch";
import ses from "@/data/mail-sender-ses.json";
import { MAIL_SENDER_NAMES, NEXT_RECIPIENTS, PUBLISHED_RECIPIENTS } from "@/data/privacy-facts";
import { noticeFor, PRIVACY_NOTICE } from "@/data/privacy-notice";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { companyValue } from "@/lib/legal-companies";
import { LEGAL_TEXT, legalDayProblems, legalTextFor, legalTextProblems } from "@/lib/legal-text";
import { noticeText, privacyNoticeProblems } from "@/lib/privacy-notice";
import { SES_REGION } from "@/server/mail-ses-auth";

/** With the switch on Amazon every public text says Amazon, in all languages, and nothing of it is said with another sender. */
const VERSION = "2099-01-01";
const SET: LegalCompanies = { mailSender: "luxembourg", mailbox: "ireland" };
const sending = PRIVACY_NOTICE!.sections.flatMap(({ paragraphs }) => paragraphs).filter(({ text }) => text.tr.includes("{mailSender}"));
const allOf = (provider: MailProvider) => JSON.stringify([noticeFor(provider), legalTextFor(provider)]);

describe("the sender in the public texts is the sender of the switch", () => {
  it("both lists, the notice and the switched code say the same name, and the place is that of the calls", () => {
    for (const name of [PUBLISHED_RECIPIENTS.mailSender, NEXT_RECIPIENTS.mailSender, PRIVACY_NOTICE!.values.mailSender, ses.mailSender]) expect(name).toBe(MAIL_SENDER_NAMES.ses);
    expect([SES_REGION, ses.sending.en.includes("Place of the data: Germany (Frankfurt).")]).toEqual(["eu-central-1", true]);
  });

  it("the texts pass the checks of a release", () => {
    expect(privacyNoticeProblems({ ...PRIVACY_NOTICE!, version: VERSION }, VERSION, true)).toEqual([]);
    expect(legalTextProblems()).toEqual([]);
  });

  it.each([...SUPPORTED_LOCALES])("nobody reads of another sender: %s", (locale) => {
    const notice = PRIVACY_NOTICE!.sections.flatMap(({ title, paragraphs }) => [title, ...paragraphs.flatMap((one) => [one.text, ...(one.later ?? []).map(({ text }) => text)])])
      .map((text) => noticeText(PRIVACY_NOTICE!, text, locale, SET));
    const legal = Object.values(LEGAL_TEXT.paragraphs).flatMap((parts) => parts.flatMap(({ text }) => (text ? [text[locale]] : [])));
    for (const text of [...notice, ...legal]) expect(text).not.toMatch(/SendGrid|Twilio/i);
    const own = notice.filter((text) => text.includes("Amazon"));
    expect(own).toHaveLength(1);
    expect(own[0]).toContain("Amazon SES");
    expect(own[0]).toContain("Amazon Web Services EMEA SARL");
    expect(own[0]).not.toMatch(/Google|\{/);
    expect(LEGAL_TEXT.paragraphs["motion.webForm"]).toEqual([{ text: ses.webForm }]);
    expect(ses.webForm[locale]).toMatch(/Amazon/);
    expect(ses.webForm[locale]).not.toMatch(/Google/);
  });

  it("everything else is the text of the other sender", () => {
    const other = noticeFor("sendgrid");
    const changed = PRIVACY_NOTICE!.sections.flatMap((section, s) => section.paragraphs.filter((paragraph, p) => JSON.stringify(paragraph) !== JSON.stringify(other.sections[s].paragraphs[p])));
    expect(changed).toEqual(sending);
    expect(sending).toHaveLength(1);
    expect(sending[0].text).toEqual(ses.sending);
    expect(PRIVACY_NOTICE!.companies.mailbox).toEqual(other.companies.mailbox);
  });

  it.each(["sendgrid", "google"] as const)("with %s as the sender no text says Amazon", (provider) => {
    expect(allOf(provider)).not.toMatch(/Amazon|AWS/);
  });

  it("a switch that names nobody builds no text", () => {
    expect(() => noticeFor("pigeon" as MailProvider)).toThrow();
    expect(() => legalTextFor("pigeon" as MailProvider)).toThrow();
  });
});

describe("the company is one of Amazon's", () => {
  const problems = (mailSender: LegalCompanyChoice | null) =>
    legalDayProblems(null, LEGAL_STEPS, {}, VERSION, [], null, undefined, { mailSender, mailbox: "ireland" }).filter((one) => one.startsWith("company"));

  it.each(["turkiye", "luxembourg"] as const)("%s is taken, and the page names it", (choice) => {
    expect(problems(choice)).toEqual([]);
    expect(companyValue("mailSenderCompany", "en", PRIVACY_NOTICE, { ...SET, mailSender: choice })).toBe(ses.companies[choice].en);
  });

  it.each(["usa", "ireland", null] as const)("%s, left over from another sender or not chosen, keeps the texts back", (choice) => {
    expect(problems(choice)).toEqual(["company mailSender: not chosen"]);
    expect(() => companyValue("mailSenderCompany", "en", PRIVACY_NOTICE, { ...SET, mailSender: choice })).toThrow(/company mailSender/);
  });

  it("and none of them stands for another sender", () => {
    for (const provider of ["sendgrid", "google"] as const) {
      expect(() => companyValue("mailSenderCompany", "en", noticeFor(provider), { ...SET, mailSender: "turkiye" })).toThrow(/none of this sender/);
    }
  });
});

it.each([...SUPPORTED_LOCALES])("the deletion form does not say that the mail comes in two languages only: %s", (locale) => {
  const messages = JSON.parse(readFileSync(path.resolve(import.meta.dirname, `../messages/${locale}.json`), "utf8")) as Record<string, string>;
  const html = renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={messages} timeZone="UTC">
      <AccountDeletionRequestForm product="motion" locale={locale} />
    </NextIntlClientProvider>,
  );
  expect(html).toContain("<form");
  expect(html).not.toContain("data-account-deletion-lang-notice");
});
