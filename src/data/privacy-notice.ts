import type { Locale } from "@/i18n/locales";
import type { PrivacyValues } from "@/data/privacy-facts";

/**
 * YL-073: the place for the next site privacy notice. It holds APPROVED text only. This repository is public: a draft
 * does not belong here, not even switched off. A draft is checked where it lies:
 *
 *   PRIVACY_NOTICE_DRAFT=/path/to/draft.json pnpm exec vitest run tests/privacy-notice.test.tsx
 */

/** Paragraphs that are only true with a feature on or off; the page picks them from the feature's own switch. */
export const NOTICE_CONDITIONS = ["formOpen", "formClosed", "gateOn", "altchaOn", "eventsOn", "speedOn"] as const;
export type NoticeCondition = (typeof NOTICE_CONDITIONS)[number];

export interface NoticeParagraph {
  when?: NoticeCondition;
  /** `{contactDays}`, `{host}` … are filled from `values`; every language uses the same ones. */
  text: Record<Locale, string>;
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
  sections: readonly NoticeSection[];
}

export const PRIVACY_NOTICE: PrivacyNotice | null = null;
