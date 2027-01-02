import type { Locale } from "@/i18n/locales";
import { LEGAL_COMPANY_CHOICES, type LegalCompanyChoice, type LegalCompanyName, type SesCompanyChoice } from "@/data/legal-recipients";
import type { LegalStep } from "@/data/legal-steps";
import { MAIL_PROVIDER, type MailProvider } from "@/data/mail-provider-switch";
import type { PrivacyValues } from "@/data/privacy-facts";
import { NEXT_NOTICE_VERSION } from "@/data/privacy-notice-switch";
import google from "./mail-sender-google.json";
import ses from "./mail-sender-ses.json";
import source from "./privacy-notice-text.json";

/**
 * YL-073: the next site privacy notice. Its fourteen texts lie in `privacy-notice-text.json` and are shown when
 * `PRIVACY_NOTICE_LIVE` is on. `privacyNoticeProblems` compares them with the code.
 */

/** Paragraphs that are only true with a feature on or off; the page picks them from the feature's own switch. */
export const NOTICE_CONDITIONS = ["formOpen", "formClosed", "gateOn", "altchaOn", "eventsOn", "speedOn", "openingOn"] as const;
export type NoticeCondition = (typeof NOTICE_CONDITIONS)[number];

export interface NoticeParagraph {
  when?: NoticeCondition;
  /** `{contactDays}`, `{host}` … are filled from `values`; every language uses the same ones. */
  text: Record<Locale, string>;
  /** Sentences at the end of the paragraph, each from its own day (`legal-steps.ts`); with `when` only while that is true as well. */
  later?: readonly { step: LegalStep; when?: NoticeCondition; text: Record<Locale, string> }[];
}

export interface NoticeSection {
  id: string;
  title: Record<Locale, string>;
  paragraphs: readonly NoticeParagraph[];
}

export interface PrivacyNotice {
  /** YYYY-MM-DD, the same as `NEXT_NOTICE_VERSION`. */
  version: string;
  /** The values that were approved. They do not follow the code by themselves: a difference is an error. */
  values: PrivacyValues;
  /** `{mailSenderCompany}` and `{mailboxCompany}`: both names, ready in every language; `LEGAL_COMPANIES` picks one. Each has those of `companyChoices` only. */
  companies: Readonly<Record<LegalCompanyName, Readonly<Record<LegalCompanyChoice, Record<Locale, string>>>>>;
  sections: readonly NoticeSection[];
}

const text = source as unknown as Pick<PrivacyNotice, "values" | "companies" | "sections">;

const SES_COMPANIES = Object.keys(ses.companies) as SesCompanyChoice[];
/** The companies that can stand for a name in this notice. One of another sender, left over from before, is none of them. */
export const companyChoices = (notice: PrivacyNotice, name: LegalCompanyName): readonly LegalCompanyChoice[] =>
  name === "mailSender" && notice.values.mailSender === ses.mailSender ? SES_COMPANIES : LEGAL_COMPANY_CHOICES;

/**
 * The notice for one sender of the mails (YL-094). The name of the sender, its companies and one paragraph change, everything
 * else is the same text. With Google the sender is the mailbox service. A sender without texts of its own does not build.
 */
export function noticeFor(provider: MailProvider): PrivacyNotice {
  const notice = { version: NEXT_NOTICE_VERSION ?? "", ...text };
  if (provider === "sendgrid") return notice;
  const own = { google: { ...google, companies: text.companies.mailbox }, ses }[provider];
  return {
    ...notice,
    values: { ...text.values, mailSender: own.mailSender },
    companies: { ...text.companies, mailSender: own.companies as PrivacyNotice["companies"]["mailSender"] },
    sections: text.sections.map((section) => ({
      ...section,
      paragraphs: section.paragraphs.map((paragraph) => (paragraph.text.tr.includes("{mailSender}") ? { ...paragraph, text: own.sending } : paragraph)),
    })),
  };
}

export const PRIVACY_NOTICE: PrivacyNotice | null = noticeFor(MAIL_PROVIDER);
