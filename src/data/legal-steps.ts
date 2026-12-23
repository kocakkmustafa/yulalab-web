/**
 * Days of the paragraphs in `legal-text.json` and `privacy-notice-text.json` that have a day of their own. YYYY-MM-DD in
 * Türkiye; `null`: the paragraph is not shown. Nothing here is shown while `PRIVACY_NOTICE_LIVE` is off.
 * `src/lib/legal-text.ts` stops the build when a name is unknown or used by no paragraph, or when a day is not right.
 */
export const LEGAL_STEP_NAMES = [
  "accountName",
  "ageBraavolabs",
  "ageLifeos",
  "ageLifeosPage",
  "approvalCopy",
  "linksVisits",
  "mailbox",
  "receipt",
] as const;
export type LegalStep = (typeof LEGAL_STEP_NAMES)[number];
export type LegalSteps = Readonly<Record<LegalStep, string | null>>;

export const LEGAL_STEPS: LegalSteps = {
  accountName: null,
  ageBraavolabs: null,
  ageLifeos: null,
  ageLifeosPage: null,
  approvalCopy: null,
  linksVisits: null,
  mailbox: null,
  receipt: null,
};
