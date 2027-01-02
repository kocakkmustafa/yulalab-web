/**
 * YL-080: the switches of the opening in the order they go on, and what the site does while only half of them is on.
 * Names and states only, no value of a live system. The states of the day of the move are `cut-over-list.mjs`; its test
 * holds the two lists together (tests/opening-rehearsal.test.ts).
 */
import type { MailProvider } from "../../../src/data/mail-provider-switch";
import type { ANSWERS } from "./stage";

/** What each of the senders needs at the host. */
export const SENDER_SETTINGS: Readonly<Record<MailProvider, readonly string[]>> = { sendgrid: ["SENDGRID_API_KEY"], google: ["MAIL_GOOGLE_KEY", "MAIL_GOOGLE_USER"], ses: ["MAIL_SES_KEY_ID", "MAIL_SES_SECRET_KEY"] };

export type Step = { name: string; needs: readonly string[]; read: "build" | "run" | "both"; why: string };

/** The order of docs/operations/cut-over.md and mail-trigger.md: what a form needs stands before the form. */
export const orderOf = (sender: MailProvider): readonly Step[] => [
  { name: "YULA_FROM_NAME", needs: [], read: "run", why: "with another name no mail leaves and a data request is refused" },
  { name: "DATA_REQUEST_COMPLETION_SECRET", needs: ["DATA_REQUEST_COMPLETION_EXPIRES_AT"], read: "run", why: "our side can close a request; its key stands in the database first" },
  { name: "ALTCHA_ENABLED", needs: ["ALTCHA_HMAC_KEY"], read: "both", why: "check against robots" },
  { name: "REQUEST_GATE_ENABLED", needs: [], read: "both", why: "request limit that all servers share" },
  { name: "MAIL_SITE_TEXT_ENABLED", needs: [], read: "run", why: sender !== "sendgrid" ? "not read with Google and Amazon: every mail is our own text" : "our own mail text in the language of the page" },
  { name: "NEXT_PUBLIC_W8_EXPERIENCE", needs: [], read: "build", why: "3D opening" },
  { name: "NEXT_PUBLIC_JOURNEY_PAGES", needs: [], read: "build", why: "new look of the products list and the text pages" },
  { name: "LEADS_ENABLED", needs: ["YULA_INTAKE_DATABASE_URL", "DATA_REQUEST_TOKEN_CURRENT_KEY_ID", "DATA_REQUEST_TOKEN_CURRENT_SECRET"], read: "both", why: "contact, consulting and deletion forms" },
  { name: "STUDIO_ENABLED", needs: ["LEADS_ENABLED"], read: "both", why: "studio form" },
  { name: "MAIL_CRON_SECRET", needs: ["YULA_MAIL_DATABASE_URL", ...SENDER_SETTINGS[sender]], read: "run", why: "the mail timer may call; it opens last of the mail steps" },
  { name: "STAFF_NOTICE_ENABLED", needs: ["STAFF_NOTICE_TO"], read: "run", why: "note to the person on our side" },
  { name: "NEXT_PUBLIC_ATTRIBUTION_ENABLED", needs: ["ATTRIBUTION_SECRET", "YULA_TALLY_DATABASE_URL"], read: "build", why: "the choice, and the visit count after a yes" },
  { name: "EVENTS_V2_ENABLED", needs: [], read: "run", why: "the home page and the forms in the visit count" },
  { name: "NEXT_PUBLIC_FIELD_SPEED_ENABLED", needs: ["YULA_BUILD_SHA", "YULA_TALLY_DATABASE_URL"], read: "build", why: "speed measurement after a yes" },
  { name: "ERROR_REPORTS_ENABLED", needs: [], read: "run", why: "error reports in the log; here they would show a fault nobody saw" },
];
/** Known switches that stay off, also in the rehearsal. */
export const STAY_OFF: Readonly<Record<string, string>> = {
  YULA_PURGE_ENABLED: "automatic deletion: the founder's own word; here only counted, nothing deleted",
  MAIL_QUOTA_ENABLED: "needs the provider's real numbers; off = the fixed limits",
  NEXT_PUBLIC_PRESS_PAGE_ENABLED: "press page: off until the founder says otherwise",
  NEXT_PUBLIC_JOURNEY_SCENE: "scroll scene of the projects list: off until the founder says otherwise",
};
/** The build the rehearsal needs: switches that are read while building. */
export const BUILD: Readonly<Record<string, string>> = {
  NEXT_PUBLIC_W8_EXPERIENCE: "1", NEXT_PUBLIC_JOURNEY_PAGES: "1", LEADS_ENABLED: "1", STUDIO_ENABLED: "true", ALTCHA_ENABLED: "1", REQUEST_GATE_ENABLED: "1",
  NEXT_PUBLIC_ATTRIBUTION_ENABLED: "1", NEXT_PUBLIC_FIELD_SPEED_ENABLED: "1",
};
/** The same build with the forms closed: the resting version of cut-over.md. */
export const RESTING_BUILD: Readonly<Record<string, string>> = { ...BUILD, LEADS_ENABLED: "0", STUDIO_ENABLED: "false" };
/**
 * YL-092: with open forms no version older than this one goes back in place (docs/operations/cloudflare-rollback.md). It is
 * the first on main whose links in the mails are the ones of today and whose counting has a login of its own; it runs on
 * every migration there is. opening-rehearsal.yml builds it and walks the act "one-back" with it. When that act turns red
 * because of a new migration or a new form of a link, a later commit belongs here, and the page says why.
 * The act counts no visits: a migration that touches the counting is read by hand.
 */
export const OLDEST_WAY_BACK = "916e66ce238124044a43d89d4cd810de51a68d23";
/** Closing without a build: line 1 of "Stop and way back". */
export const CLOSED = { LEADS_ENABLED: "0", STUDIO_ENABLED: "false" } as const;

type Answer = keyof typeof ANSWERS;
/** `undefined` takes a setting away. `mail`: the answer to the mail timer once something waits. */
export type HalfSet = { id: string; says: string; change: Readonly<Record<string, string | undefined>>; lead: Answer; studio: Answer; request: Answer; mail: 200 | 401 | 503 };
export const halfSetsOf = (sender: MailProvider): readonly HalfSet[] => [
  { id: "forms-missing", says: "form switch not set", change: { LEADS_ENABLED: undefined }, lead: "closed", studio: "closed", request: "closed", mail: 200 },
  { id: "forms-misspelled", says: "form switch with a word the code does not know", change: { LEADS_ENABLED: "yes" }, lead: "closed", studio: "closed", request: "closed", mail: 200 },
  { id: "studio-missing", says: "studio switch not set", change: { STUDIO_ENABLED: undefined }, lead: "accepted", studio: "closed", request: "accepted", mail: 200 },
  { id: "check-without-key", says: "check against robots on, its key missing", change: { ALTCHA_HMAC_KEY: undefined }, lead: "unavailable", studio: "unavailable", request: "unavailable", mail: 200 },
  { id: "check-misspelled", says: "check against robots with an unknown word", change: { ALTCHA_ENABLED: "yes" }, lead: "closed", studio: "closed", request: "closed", mail: 200 },
  { id: "limit-misspelled", says: "request limit with an unknown word", change: { REQUEST_GATE_ENABLED: "yes" }, lead: "closed", studio: "closed", request: "closed", mail: 200 },
  { id: "no-database", says: "forms on, their database access missing", change: { YULA_INTAKE_DATABASE_URL: undefined }, lead: "unavailable", studio: "unavailable", request: "unavailable", mail: 200 },
  { id: "no-link-key", says: "forms on, the key of the confirmation link missing", change: { DATA_REQUEST_TOKEN_CURRENT_SECRET: undefined }, lead: "accepted", studio: "accepted", request: "unavailable", mail: 200 },
  { id: "old-sender-name", says: "forms on, sender name of before", change: { YULA_FROM_NAME: "YULALAB" }, lead: "accepted", studio: "accepted", request: "unavailable", mail: 503 },
  ...SENDER_SETTINGS[sender].map((name): HalfSet => ({ id: `no-${name.toLowerCase().replaceAll("_", "-")}`, says: `forms on, ${name} missing; the other sender is set up and must not take over`, change: { [name]: undefined }, lead: "accepted", studio: "accepted", request: "unavailable", mail: 503 })),
  ...(sender === "google" ? [{ id: "broken-google-key", says: "forms on, the key file of Google cut short", change: { MAIL_GOOGLE_KEY: "{" }, lead: "accepted", studio: "accepted", request: "unavailable", mail: 503 } as const] : []),
  ...(sender === "ses" ? [{ id: "broken-ses-key", says: "forms on, the secret key of Amazon cut short", change: { MAIL_SES_SECRET_KEY: "x" }, lead: "accepted", studio: "accepted", request: "unavailable", mail: 503 } as const] : []),
  { id: "no-mail-secret", says: "forms on, the mail timer may not call yet", change: { MAIL_CRON_SECRET: undefined }, lead: "accepted", studio: "accepted", request: "accepted", mail: 401 },
  { id: "note-without-address", says: "note to us on, its address missing", change: { STAFF_NOTICE_TO: undefined }, lead: "accepted", studio: "accepted", request: "accepted", mail: 503 },
];
