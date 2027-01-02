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
  "approvalByLink",
  "approvalCleanup",
  "approvalCopy",
  "approvalRecords",
  "approvalRefusal",
  "counterCleanup",
  "databaseCopies",
  "linksVisits",
  "mailbox",
  "receipt",
  "recording",
] as const;
export type LegalStep = (typeof LEGAL_STEP_NAMES)[number];
export type LegalSteps = Readonly<Record<LegalStep, string | null>>;

/** A step whose texts build on those of another one: not without it and not before it; the same day is right. */
export const LEGAL_STEP_AFTER: Readonly<Partial<Record<LegalStep, LegalStep>>> = {
  approvalByLink: "approvalRefusal",
  approvalCleanup: "approvalRecords",
  approvalRefusal: "approvalRecords",
  counterCleanup: "approvalRecords",
};

/**
 * A step whose texts tell of more than one thing: the day from which each of them is so, `null` while it is not. All of them
 * are so from one day, and that is the day of the step; a part that is so before `LEGAL_TEXT_DAY` counts from that day on.
 * Written when the change is made, also while the texts are not shown yet: without it the page would say the old thing.
 */
export type LegalStepParts = Readonly<Partial<Record<LegalStep, Readonly<Record<string, string | null>>>>>;
export const LEGAL_STEP_PARTS: LegalStepParts = {
  approvalRecords: { approvalAnswers: null, daysOfUse: null },
};

/**
 * The day on which the next legal texts are first on the pages: the day of every paragraph and note without a step. Written
 * once, together with the first `NEXT_NOTICE_VERSION`, and never changed after that: a later notice has a new version, the
 * other pages do not.
 */
export const LEGAL_TEXT_DAY: string | null = null;

export const LEGAL_STEPS: LegalSteps = {
  accountName: null,
  ageBraavolabs: null,
  ageLifeos: null,
  ageLifeosPage: null,
  approvalByLink: null,
  approvalCleanup: null,
  approvalCopy: null,
  approvalRecords: null,
  approvalRefusal: null,
  counterCleanup: null,
  // The provider's own daily copies. Needed before the forms open; the plan (7 days) and the place of the copies are verified first.
  databaseCopies: null,
  linksVisits: null,
  mailbox: null,
  receipt: null,
  recording: null,
};
