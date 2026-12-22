/**
 * YL-073: the periods and recipients a privacy notice of this site has to name, as the code has them.
 *
 * Plain copies, because the notice must not import the database code. `tests/privacy-facts.test.ts` compares every line
 * with the place that really decides it, so a change there is red here until this file and the notice follow.
 * Explained in `docs/operations/data-recipients-and-periods.md`.
 */
export const PRIVACY_PERIODS = {
  /** Contact record, and the record of the notice that was read. */
  contactDays: 180,
  /** Row of the sending queue, from its creation. */
  queueDays: 30,
  /** Least time a delivered row stays. */
  deliveredHours: 24,
  /** Data request that was not verified, or is completed. */
  requestDays: 30,
  /** Data request that is verified and still open, from the day it was sent. */
  openRequestDays: 90,
  /** What stays of a completed data request: number, day, result. From the day it was completed. */
  requestProofYears: 3,
  /** Link in the verification mail. */
  linkHours: 24,
  /** Anonymous event record. */
  eventDays: 30,
  /** Longest counting window of the request limit; the row ends with it. */
  limitHours: 24,
  /** A used proof of the check against robots stays refused for at most this long. */
  proofMinutes: 20,
  /** Counting window of the limit per minute. The digest itself stays in memory until a clean-up there or the end of the process. */
  memorySeconds: 60,
  /** Counters of the speed measurement, from the start of the week. */
  speedWeeks: 13,
  /** Encrypted backup file. */
  backupDays: 7,
} as const;

/** `null`: the code does not name this recipient. A notice cannot go live before it is known. */
export const PRIVACY_RECIPIENTS: Readonly<Record<"host" | "mailSender" | "mailbox" | "consentService" | "backup" | "database", string | null>> = {
  host: "Netlify",
  mailSender: "Twilio SendGrid",
  mailbox: "Google Workspace",
  consentService: "Supabase",
  // YL-055: a private target; which one is not decided yet.
  backup: null,
  database: null,
};

export type PrivacyValues = Record<keyof typeof PRIVACY_PERIODS, number> & Record<keyof typeof PRIVACY_RECIPIENTS, string>;
