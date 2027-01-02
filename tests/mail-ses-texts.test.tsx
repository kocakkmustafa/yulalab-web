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
import google from "@/data/mail-sender-google.json";
import ses from "@/data/mail-sender-ses.json";
import { MAIL_SENDER_NAMES, NEXT_RECIPIENTS, PUBLISHED_RECIPIENTS } from "@/data/privacy-facts";
import { noticeFor, PRIVACY_NOTICE } from "@/data/privacy-notice";
import { type Locale, SUPPORTED_LOCALES } from "@/i18n/locales";
import { companyValue } from "@/lib/legal-companies";
import { LEGAL_TEXT, legalDayProblems, legalTextFor, legalTextProblems } from "@/lib/legal-text";
import { noticeText, privacyNoticeProblems } from "@/lib/privacy-notice";
import { SES_REGION } from "@/server/mail-ses-auth";

/** With the switch on Amazon every public text says Amazon, in all languages, and nothing of it is said with another sender. */
const VERSION = "2099-01-01";
const SET: LegalCompanies = { mailSender: "luxembourg", mailbox: "ireland" };
const sending = PRIVACY_NOTICE!.sections.flatMap(({ paragraphs }) => paragraphs).filter(({ text }) => text.tr.includes("{mailSender}"));
/** From Google's entry: what the service receives (true of both), and the copy in the mailbox (of Google only). */
const RECEIVES_AND_COPY: Record<Locale, [string, string]> = {
  tr: ["e-postanın içeriğini ve e-posta adresinizi alır.", "Bu e-postanın bir kopyası"],
  en: ["it receives your email address and the content of the email.", "A copy of this email"],
  "es-419": ["este servicio recibe tu dirección de correo y el contenido del correo.", "Una copia de ese correo"],
  "pt-BR": ["este serviço recebe seu endereço de e-mail e o conteúdo do e-mail.", "Uma cópia desse e-mail"],
  de: ["erhält dieser Dienst Ihre E-Mail-Adresse und den Inhalt der E-Mail.", "Eine Kopie dieser E-Mail"],
  fr: ["ce service reçoit votre adresse e-mail et le contenu de l'e-mail.", "Une copie de cet e-mail"],
  ja: ["メールアドレスとメールの内容を受け取ります。", "このメールの写し"],
  ar: ["تتلقى هذه الخدمة عنوان بريدك الإلكتروني ومحتوى الرسالة", "نسخة من هذه الرسالة"],
  it: ["questo servizio riceve il tuo indirizzo email e il contenuto dell'email.", "Una copia di questa email"],
  ko: ["이 서비스가 이메일 주소와 이메일 내용을 받습니다.", "이 이메일의 사본"],
  id: ["layanan ini menerima alamat email Anda dan isi email.", "Salinan email itu"],
  pl: ["usługa otrzymuje Twój adres e-mail i treść wiadomości.", "Kopia tego e-maila"],
  hi: ["आपका ईमेल पता और ईमेल की सामग्री मिलती है।", "इस ईमेल की एक प्रति"],
  "zh-Hans": ["该服务会接收您的电子邮件地址和邮件内容。", "该邮件的副本"],
};
/** Where a language says one sentence of the English text in two: Japanese the returned mail and the list, Korean the list. */
const SENTENCES: Partial<Record<Locale, number>> = { ja: 13, ko: 12 };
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

  it.each([...SUPPORTED_LOCALES])("says what the service receives and nothing of a copy that only Google keeps: %s", (locale) => {
    const [receives, copy] = RECEIVES_AND_COPY[locale];
    expect(google.sending[locale]).toContain(receives);
    expect(google.sending[locale]).toContain(copy);
    expect(ses.sending[locale].split(receives)).toHaveLength(2);
    expect(ses.sending[locale]).not.toContain(copy);
    // As many sentences as the English text: none left over from a broken join, none gone.
    const clauses = (text: string) => text.replace(/EE\. UU\./g, "").split(/[.。।](?:\s|$|(?=[^\s\d]))/u).filter((one) => one.trim()).length;
    expect(clauses(ses.sending[locale])).toBe(SENTENCES[locale] ?? clauses(ses.sending.en));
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

  it("the steps for the account name every permission that a mail needs", () => {
    const read = (file: string) => readFileSync(path.resolve(import.meta.dirname, "..", file), "utf8");
    expect(read("src/server/mail-ses.ts")).toContain("ConfigurationOverrides: { Tracking:");
    for (const permission of ["ses:SendEmail", "ses:SendRawEmail", "ses:ApplyTrackingConfigurationOverrides"]) expect(read("docs/operations/mail-ses.md")).toContain(`\`${permission}\``);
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
