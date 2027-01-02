/**
 * The day on which each recipient of the next privacy texts was gone through for a release. YYYY-MM-DD in Türkiye.
 * `PRIVACY_NOTICE_LIVE` cannot be on before. A recipient that leaves the texts leaves this list as well. `mailSender` is the
 * service that `mail-provider-switch.ts` chooses: another choice needs a new day.
 */
export const LEGAL_RECIPIENT_NAMES = ["host", "database", "mailSender", "accountMail", "mailbox", "backupJob"] as const;
export type LegalRecipients = Readonly<Record<(typeof LEGAL_RECIPIENT_NAMES)[number], string | null>>;

export const LEGAL_RECIPIENTS: LegalRecipients = { host: null, database: null, mailSender: null, accountMail: null, mailbox: null, backupJob: null };

/**
 * The company of a group that the notice names, one of the two under `companies` in `privacy-notice-text.json`: "usa" or
 * "ireland". `PRIVACY_NOTICE_LIVE` cannot be on while one is `null`. With Google as the sender both must be the same. With
 * Amazon as the sender `mailSender` is one of the two in `mail-sender-ses.json`, the one our contract is with.
 */
export const LEGAL_COMPANY_CHOICES = ["usa", "ireland"] as const;
export type SesCompanyChoice = "turkiye" | "luxembourg";
export type LegalCompanyChoice = (typeof LEGAL_COMPANY_CHOICES)[number] | SesCompanyChoice;
export const LEGAL_COMPANY_NAMES = ["mailSender", "mailbox"] as const;
export type LegalCompanyName = (typeof LEGAL_COMPANY_NAMES)[number];
export type LegalCompanies = Readonly<Record<LegalCompanyName, LegalCompanyChoice | null>>;

export const LEGAL_COMPANIES: LegalCompanies = { mailSender: null, mailbox: null };
