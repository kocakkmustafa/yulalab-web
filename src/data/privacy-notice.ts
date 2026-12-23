import type { Locale } from "@/i18n/locales";
import type { LegalCompanyChoice, LegalCompanyName } from "@/data/legal-recipients";
import type { LegalStep } from "@/data/legal-steps";
import type { PrivacyValues } from "@/data/privacy-facts";
import { NEXT_NOTICE_VERSION } from "@/data/privacy-notice-switch";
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
  /** Sentences at the end of the paragraph, each from its own day (`legal-steps.ts`). */
  later?: readonly { step: LegalStep; text: Record<Locale, string> }[];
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
  /** `{mailSenderCompany}` and `{mailboxCompany}`: both names, ready in every language; `LEGAL_COMPANIES` picks one. */
  companies: Readonly<Record<LegalCompanyName, Readonly<Record<LegalCompanyChoice, Record<Locale, string>>>>>;
  sections: readonly NoticeSection[];
}

const text = source as unknown as Pick<PrivacyNotice, "values" | "companies" | "sections">;

export const PRIVACY_NOTICE: PrivacyNotice | null = { version: NEXT_NOTICE_VERSION ?? "", ...text };
