import { MAIL_PROVIDER } from "@/data/mail-provider-switch";
import { PROCESS_LOCALES, STAFF_PROCESS_LOCALE, type ProcessLocale } from "@/i18n/process-locale";
import {
  dataRequestTokenKeyring,
  dataRequestTokenKeyringMissing,
} from "@/server/data-request-token";
import {
  mailIdentityDiagnosticCodes,
  resolveMailIdentity,
} from "@/server/mail-identity";
import { googleMailSetup } from "@/server/mail-google-auth";
import { MAIL_PROVIDER_KEY_ENV, mailProviderKey } from "@/server/mail-provider";
import { sesMailSetup } from "@/server/mail-ses-auth";
import type { OutboxEventType, QueuedMailType } from "@/server/mail-types";
import { staffNotice } from "@/server/staff-notice";

/**
 * Which event types can be delivered right now, and which template and
 * environment variables they need (WEB-069 slice 2: moved out of mail.ts
 * unchanged; only `export` was added to `isDeliverable` and `templateFor`,
 * which mail.ts and mail-sendgrid.ts call). Environment variable NAMES are
 * read here; values are never logged or returned.
 */

/**
 * Which event types this consumer can currently put an address on.
 *
 * ONE declaration, read from two places: the claim query filters on it, and
 * `resolveRecipient` refuses anything it excludes. Two lists would drift —
 * and the drift is silent in the worst direction, because a type the query
 * claims but the resolver blocks is a row that costs a batch slot forever.
 */
const HAS_ADDRESS: Record<QueuedMailType, () => boolean> = {
  lead_internal_route: () => resolveMailIdentity().internalRoute.ready,
  data_request_staff_notice: () => staffNotice().state === "ready",
  data_request_verification: () => {
    try {
      dataRequestTokenKeyring();
      return true;
    } catch {
      return false;
    }
  },
};

/**
 * Can this event type be delivered right now?
 *
 * An address AND the templates it needs. Per TYPE rather than globally: the
 * missing internal-route template used to make the whole transport report
 * itself unconfigured, so setting YULA_LEADS_INTERNAL_ADDRESS — a small, low-risk
 * change — silently stopped every other mail type. A type that is missing
 * something is `blocked`: not sent, not stamped, and no attempt spent, so it
 * resumes the moment the variable is set.
 */
export function isDeliverable(type: QueuedMailType): boolean {
  return HAS_ADDRESS[type]() && missingTemplatesFor(type).length === 0;
}

export function deliverableEventTypes(): QueuedMailType[] {
  return (Object.keys(HAS_ADDRESS) as QueuedMailType[]).filter(isDeliverable);
}

/**
 * Env vars that are absent and are holding an addressed event type back.
 *
 * Surfaced through DrainResult, not just consulted here — the previous
 * version documented itself as being "so an operator can see WHICH one is
 * missing" while its only caller was `mailTransport()`, so a queue reported
 * `blocked: N` and no way to find out why.
 */
export function missingTemplates(): string[] {
  const missing = (Object.keys(HAS_ADDRESS) as QueuedMailType[])
    .filter((type) => HAS_ADDRESS[type]())
    .flatMap(missingTemplatesFor);
  if (MAIL_PROVIDER !== "sendgrid") missing.push(...missingProviderSettings());
  const notice = staffNotice();
  if (notice.state === "refused") missing.push(...notice.problems);
  const keyringMissing = dataRequestTokenKeyringMissing();
  missing.push(...keyringMissing);
  try {
    dataRequestTokenKeyring();
  } catch {
    if (keyringMissing.length === 0) missing.push("DATA_REQUEST_TOKEN_KEYRING");
  }
  return [...new Set(missing)];
}

/** The settings of the chosen provider that are missing or not usable. The other provider's do not count. */
function missingProviderSettings(): readonly string[] {
  if (MAIL_PROVIDER !== "sendgrid") {
    const setup = MAIL_PROVIDER === "google" ? googleMailSetup() : sesMailSetup();
    return setup.ready ? [] : setup.problems;
  }
  return mailProviderKey() ? [] : [MAIL_PROVIDER_KEY_ENV];
}

export function dataRequestDeliveryMissingConfig(): string[] {
  const missing = dataRequestTokenKeyringMissing();
  missing.push(...missingProviderSettings());
  const identity = resolveMailIdentity().transport;
  missing.push(...mailIdentityDiagnosticCodes(identity));
  missing.push(...missingTemplatesFor("data_request_verification"));
  try {
    dataRequestTokenKeyring();
  } catch {
    if (missing.length === 0) missing.push("DATA_REQUEST_TOKEN_KEYRING");
  }
  return [...new Set(missing)];
}

export function templateFor(eventType: OutboxEventType, locale: ProcessLocale): string {
  const definition = templateDefinition(eventType, locale);
  if (process.env[definition.envKey] !== definition.templateId) {
    throw new Error("mail template configuration is invalid");
  }
  return definition.templateId;
}

type TemplateDefinition = Readonly<{ envKey: string; templateId: string }>;

/** A mail to a person needs a template in EVERY process language; the type says so. */
const TEMPLATE_CATALOG: Readonly<{
  lead_internal_route: Readonly<Record<typeof STAFF_PROCESS_LOCALE, TemplateDefinition>>;
  data_request_verification: Readonly<Record<ProcessLocale, TemplateDefinition>>;
}> = Object.freeze({
  lead_internal_route: Object.freeze({
    tr: Object.freeze({
      envKey: "SENDGRID_TEMPLATE_LEAD_INTERNAL_ROUTE_TR",
      templateId: "d-2ce67d70cec249aeab61577361a50572",
    }),
  }),
  data_request_verification: Object.freeze({
    tr: Object.freeze({
      envKey: "SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_TR",
      templateId: "d-934e79bac8f841dfb7066e169d8f4ffc",
    }),
    en: Object.freeze({
      envKey: "SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_EN",
      templateId: "d-e9aeeaa9dc8949679777b61eed0f41dc",
    }),
  }),
});

/**
 * Template ids substituted for the pinned ones, keyed by env var NAME (WEB-212).
 * Empty in production: the pinned ids above are the only default and nothing
 * outside the process can change them (no env switch, on purpose — the pin
 * is what makes a mistyped or swapped template variable fail closed). Tests
 * pass fake ids so no real provider id lives in a fixture; call with
 * `undefined` to restore the pinned ids.
 */
let templateIdOverrides: Readonly<Record<string, string>> | undefined;

export function setTemplateIdOverrides(
  overrides: Readonly<Record<string, string>> | undefined,
): void {
  templateIdOverrides = overrides ? Object.freeze({ ...overrides }) : undefined;
}

function templateDefinition(
  eventType: OutboxEventType,
  locale: ProcessLocale,
): TemplateDefinition {
  const byLocale: Partial<Record<ProcessLocale, TemplateDefinition>> = TEMPLATE_CATALOG[eventType];
  const pinned = byLocale[locale];
  if (!pinned) throw new Error("mail template configuration is invalid");
  const override = templateIdOverrides?.[pinned.envKey];
  // An empty or whitespace-only override is not a template id: keep the pinned one.
  return override === undefined || override.trim() === ""
    ? pinned
    : { envKey: pinned.envKey, templateId: override };
}

/** Which locales each deliverable event actually needs a template for. */
const TEMPLATE_LOCALES: Record<QueuedMailType, readonly ProcessLocale[]> = {
  data_request_staff_notice: [], // Our own text: staff-notice.ts.
  // Written to our own inbox, which is Turkish.
  lead_internal_route: [STAFF_PROCESS_LOCALE],
  data_request_verification: PROCESS_LOCALES,
};

/**
 * Template env vars this event type needs and does not have.
 *
 * Feeds `isDeliverable`, so a type with no template is BLOCKED rather than
 * attempted. Without that, `configured` was true, the provider rejects an empty
 * `template_id`, and on a daily schedule MAX_ATTEMPTS retires every row
 * in five days — permanent loss reported as ordinary provider failures.
 *
 * All locales of a type, not one: the claim query filters by event_type, so
 * that is the granularity at which a type can be held back. A verification
 * mail with a Turkish template and no English one would otherwise deliver to some
 * people and burn the retries of others.
 */
function missingTemplatesFor(type: QueuedMailType): string[] {
  if (type === "data_request_staff_notice") return [];
  // Google and Amazon get no template: every text is ours (mail-content.ts), and nothing waits for an id.
  if (MAIL_PROVIDER !== "sendgrid") return [];
  return TEMPLATE_LOCALES[type]
    .flatMap((locale) => {
      const definition = templateDefinition(type, locale);
      const configured = process.env[definition.envKey];
      if (configured === undefined || configured === "") return [definition.envKey];
      if (configured !== definition.templateId) return [`INVALID_${definition.envKey}`];
      return [];
    });
}
