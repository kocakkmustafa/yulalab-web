/**
 * YL-094: the one switch for the service that sends the mails of this site. A constant, not an environment variable: the
 * pages are built ahead and the sender runs later, and what a page says about the sender must be what the sender does.
 *
 * It chooses the sender (`src/server/mail-transport.ts`), the words of the mails, the settings that are asked for, and the
 * public texts that name the service (`mail-sender-google.json`, `mail-sender-ses.json`). A missing setting never leads back to the other sender.
 *
 * On: docs/operations/mail-google.md, then "google" here in a commit of its own. Its reserve is "ses" (docs/operations/mail-ses.md):
 * a person changes over, nothing does it by itself. Way back: the name from before and a new build.
 *
 * No text in this file: it is in the browser bundle.
 */
export type MailProvider = "sendgrid" | "google" | "ses";

export const MAIL_PROVIDER: MailProvider = "sendgrid";
