import type { ProcessLocale } from "@/i18n/process-locale";
import { type MailDefinition, type MailVariables, renderMail, type RenderedMail } from "@/server/mail-render";
import type { OutboxEventType } from "@/server/mail-types";

/** Mail to a person outside. Everything else in the queue goes to our own inbox. */
export type PersonMail = Exclude<OutboxEventType, "lead_internal_route">;

const define = <const V extends MailVariables>(definition: MailDefinition<V, ProcessLocale>) => definition;

/**
 * Every mail to a person, in every process language. A new event type or a new
 * process language does not compile until its texts are here.
 *
 * The Turkish and English sentences are the published ones of the page the
 * link opens (src/data/verification-copy.ts), not new copy. The wording that
 * leaves today is stored at the provider and was never recorded here, so this
 * text is sent only with MAIL_SITE_TEXT_ENABLED=1 (docs/operations/process-mails.md).
 */
export const PROCESS_MAILS = Object.freeze({
  data_request_verification: define({
    variables: {
      verificationUrl: { kind: "link", page: "/data-request/verify", fragment: /^token=[0-9a-f]{64}$/ },
    },
    action: "verificationUrl",
    texts: {
      tr: {
        subject: "Veri talebini doğrula · Yula Lab",
        heading: "Veri talebini doğrula",
        paragraphs: ["Bu işlem, talebin e-posta adresinin size ait olduğunu doğrular."],
        action: "Talebi doğrula",
      },
      en: {
        subject: "Verify data request · Yula Lab",
        heading: "Verify your data request",
        paragraphs: ["This action confirms that the request email address belongs to you."],
        action: "Verify request",
      },
    },
  }),
}) satisfies Readonly<Record<PersonMail, unknown>>;

export function renderDataRequestVerification(locale: ProcessLocale, verificationUrl: string): RenderedMail {
  return renderMail(PROCESS_MAILS.data_request_verification, locale, { verificationUrl });
}

/** Each mail to a person with its own values: a new one does not compile until it is here. */
export const RENDER_PERSON_MAIL: Readonly<Record<PersonMail, (locale: ProcessLocale, data: Record<string, string>) => RenderedMail>> = {
  data_request_verification: (locale, data) => renderDataRequestVerification(locale, data.verificationUrl),
};

/** Off unless exactly "1": then our own text is sent instead of the provider's stored template. */
export function siteMailTextEnabled(): boolean {
  return process.env.MAIL_SITE_TEXT_ENABLED === "1";
}
