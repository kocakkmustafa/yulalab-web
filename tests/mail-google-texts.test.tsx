import { readFileSync } from "node:fs";
import path from "node:path";
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/data/mail-provider-switch", () => ({ MAIL_PROVIDER: "google" }));

import { AccountDeletionRequestForm } from "@/components/legal/AccountDeletionRequestForm";
import { LEGAL_STEPS } from "@/data/legal-steps";
import type { LegalCompanies } from "@/data/legal-recipients";
import google from "@/data/mail-sender-google.json";
import { MAIL_SENDER_NAMES, NEXT_RECIPIENTS, PUBLISHED_RECIPIENTS } from "@/data/privacy-facts";
import { noticeFor, PRIVACY_NOTICE } from "@/data/privacy-notice";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { LEGAL_TEXT, legalDayProblems, legalTextFor, legalTextProblems } from "@/lib/legal-text";
import { noticeText, privacyNoticeProblems } from "@/lib/privacy-notice";

/** YL-094: with the switch on Google every public text says Google, in all languages, and passes the checks of the other one. */
const VERSION = "2099-01-01";
const SAME: LegalCompanies = { mailSender: "ireland", mailbox: "ireland" };
const read = (file: string) => readFileSync(path.resolve(import.meta.dirname, "..", file), "utf8");
const sending = PRIVACY_NOTICE!.sections.flatMap(({ paragraphs }) => paragraphs).filter(({ text }) => text.tr.includes("{mailSender}"));

describe("the sender in the public texts is the sender of the switch", () => {
  it("both lists, the notice and the switched code say the same name, and the address of the call is Google's", () => {
    for (const name of [PUBLISHED_RECIPIENTS.mailSender, NEXT_RECIPIENTS.mailSender, PRIVACY_NOTICE!.values.mailSender, google.mailSender]) expect(name).toBe(MAIL_SENDER_NAMES.google);
    expect([...read("src/server/mail-google.ts").matchAll(/= "https:\/\/([^/"]+)/g)].map((match) => match[1])).toEqual(["gmail.googleapis.com"]);
  });

  it("the texts pass the checks of a release", () => {
    expect(privacyNoticeProblems({ ...PRIVACY_NOTICE!, version: VERSION }, VERSION, true)).toEqual([]);
    expect(legalTextProblems()).toEqual([]);
  });

  it.each([...SUPPORTED_LOCALES])("nobody reads of the other sender: %s", (locale) => {
    const notice = PRIVACY_NOTICE!.sections.flatMap(({ title, paragraphs }) => [title, ...paragraphs.flatMap((one) => [one.text, ...(one.later ?? []).map(({ text }) => text)])])
      .map((text) => noticeText(PRIVACY_NOTICE!, text, locale, SAME));
    const legal = Object.values(LEGAL_TEXT.paragraphs).flatMap((parts) => parts.flatMap(({ text }) => (text ? [text[locale]] : [])));
    for (const text of [...notice, ...legal]) expect(text).not.toMatch(/SendGrid|Twilio/i);
    expect(notice.some((text) => text.includes("Google Workspace"))).toBe(true);
  });

  it("one paragraph says it, with the company of the mailbox", () => {
    expect(sending).toHaveLength(1);
    expect(sending[0].text).toEqual(google.sending);
    expect(PRIVACY_NOTICE!.companies.mailSender).toEqual(PRIVACY_NOTICE!.companies.mailbox);
    expect(LEGAL_TEXT.paragraphs["motion.webForm"]).toEqual([{ text: google.webForm }]);
  });

  it("everything else is the text of the other sender, which stays as it was", () => {
    const other = noticeFor("sendgrid");
    expect(other.values.mailSender).toBe(MAIL_SENDER_NAMES.sendgrid);
    const changed = PRIVACY_NOTICE!.sections.flatMap((section, s) => section.paragraphs.filter((paragraph, p) => JSON.stringify(paragraph) !== JSON.stringify(other.sections[s].paragraphs[p])));
    expect(changed).toEqual(sending);
    // Only the text of the paragraph changes: a condition or a later sentence of it would go unseen.
    const before = other.sections.flatMap(({ paragraphs }) => paragraphs).find(({ text }) => text.tr.includes("{mailSender}"))!;
    expect(Object.keys(before)).toEqual(["text"]);
    const legal = legalTextFor("sendgrid");
    expect(Object.keys(LEGAL_TEXT.paragraphs)).toEqual(Object.keys(legal.paragraphs));
    expect(legal.paragraphs["motion.webForm"]).toHaveLength(1);
    expect(Object.keys(legal.paragraphs["motion.webForm"][0])).toEqual(["text"]);
    expect(legal.paragraphs["motion.webForm"][0].text!.en).toContain("Twilio SendGrid");
  });

  it("sender and mailbox are one company: two different ones keep the texts back", () => {
    const problems = (companies: LegalCompanies) => legalDayProblems(null, LEGAL_STEPS, {}, "2099-01-01", [], null, undefined, companies).filter((one) => one.startsWith("company"));
    expect(problems(SAME)).toEqual([]);
    expect(problems({ mailSender: "usa", mailbox: "ireland" })).toEqual(["company mailSender: Google sends from our mailbox, so both are the same company"]);
  });
});

describe("the deletion form", () => {
  it.each([...SUPPORTED_LOCALES])("does not say that the mail comes in two languages only: %s", (locale) => {
    const messages = JSON.parse(read(`messages/${locale}.json`)) as { accountDeletion: { langNotice: string; heading: string } };
    const html = renderToStaticMarkup(
      <NextIntlClientProvider locale={locale} messages={messages as unknown as Record<string, string>} timeZone="UTC">
        <AccountDeletionRequestForm product="motion" locale={locale} />
      </NextIntlClientProvider>,
    );
    expect(html).toContain("<form");
    expect(html).not.toContain("data-account-deletion-lang-notice");
  });
});
