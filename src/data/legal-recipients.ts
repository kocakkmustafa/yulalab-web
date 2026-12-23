/**
 * The day on which each recipient of the privacy notice was gone through for a release. YYYY-MM-DD in Türkiye.
 * `PRIVACY_NOTICE_LIVE` cannot be on before. A recipient that leaves the notice leaves this list as well.
 */
export const LEGAL_RECIPIENT_NAMES = ["host", "database", "mailSender", "mailbox", "backupJob"] as const;
export type LegalRecipients = Readonly<Record<(typeof LEGAL_RECIPIENT_NAMES)[number], string | null>>;

export const LEGAL_RECIPIENTS: LegalRecipients = { host: null, database: null, mailSender: null, mailbox: null, backupJob: null };
