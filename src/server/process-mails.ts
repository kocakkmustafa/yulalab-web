import { isLocale, type Locale, SUPPORTED_LOCALES } from "@/i18n/locales";
import { isProcessLocale, type ProcessLocale } from "@/i18n/process-locale";
import {
  type MailDefinition, mailPageUrl, MailTemplateError, type MailVariables, renderMail, type RenderedMail,
} from "@/server/mail-render";
import type { OutboxEventType } from "@/server/mail-types";

/** Mail to a person outside. Everything else in the queue goes to our own inbox. */
export type PersonMail = Exclude<OutboxEventType, "lead_internal_route">;

/** Languages with our own mail text: every page language (YL-068). A new page language does not compile until its texts are here. */
export const PERSON_MAIL_LOCALES = SUPPORTED_LOCALES;
export type PersonMailLocale = Locale;

/**
 * The language of our own text. `display` is the stored page language
 * (`data_requests.display_locale`, YL-065 b); until that column exists nobody
 * passes it and the mail stays in the process language. Every page language has
 * its own text, so none is narrowed; an absent or unknown one is ignored.
 */
export function personMailLocale(stored: ProcessLocale, display?: string | null): PersonMailLocale {
  return isLocale(display) ? display : stored;
}

const define = <const V extends MailVariables>(definition: MailDefinition<V, PersonMailLocale>) => definition;

/**
 * Every mail to a person, in every language of PERSON_MAIL_LOCALES. A new
 * event type or a new language does not compile until its texts are here.
 *
 * The sentences are the published ones of the page the link opens
 * (src/data/verification-copy.ts), not new copy. The wording that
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
      "es-419": {
        subject: "Verifica tu solicitud de datos · Yula Lab",
        heading: "Verifica tu solicitud de datos",
        paragraphs: ["Esta acción confirma que la dirección de correo de la solicitud te pertenece."],
        action: "Verificar solicitud",
      },
      "pt-BR": {
        subject: "Verifique sua solicitação de dados · Yula Lab",
        heading: "Verifique sua solicitação de dados",
        paragraphs: ["Esta ação confirma que o endereço de e-mail da solicitação pertence a você."],
        action: "Verificar solicitação",
      },
      de: {
        subject: "Datenanfrage bestätigen · Yula Lab",
        heading: "Bestätigen Sie Ihre Datenanfrage",
        paragraphs: ["Diese Aktion bestätigt, dass die E-Mail-Adresse der Anfrage Ihnen gehört."],
        action: "Anfrage bestätigen",
      },
      fr: {
        subject: "Vérifiez votre demande relative aux données · Yula Lab",
        heading: "Vérifiez votre demande relative aux données",
        paragraphs: ["Cette action confirme que l’adresse e-mail associée à la demande vous appartient."],
        action: "Vérifier la demande",
      },
      it: {
        subject: "Verifica la richiesta sui dati · Yula Lab",
        heading: "Verifica la tua richiesta sui dati",
        paragraphs: ["Questa azione conferma che l'indirizzo e-mail della richiesta appartiene a te."],
        action: "Verifica la richiesta",
      },
      pl: {
        subject: "Potwierdź wniosek dotyczący danych · Yula Lab",
        heading: "Potwierdź wniosek dotyczący danych",
        paragraphs: ["Ta czynność potwierdza, że adres e-mail podany we wniosku należy do Ciebie."],
        action: "Potwierdź wniosek",
      },
      ar: {
        subject: "تأكيد طلب البيانات · Yula Lab",
        heading: "أكّد طلب بياناتك",
        paragraphs: ["يؤكد هذا الإجراء أن عنوان البريد الإلكتروني الوارد في الطلب يخصك."],
        action: "تأكيد الطلب",
      },
      ja: {
        subject: "データのご依頼の確認 · Yula Lab",
        heading: "データのご依頼を確認",
        paragraphs: ["この操作で、ご依頼に使われたメールアドレスがご本人のものであることを確認します。"],
        action: "依頼を確認",
      },
      ko: {
        subject: "데이터 요청 확인 · Yula Lab",
        heading: "데이터 요청 확인",
        paragraphs: ["이 작업은 요청에 사용한 이메일 주소가 본인 소유임을 확인합니다."],
        action: "요청 확인",
      },
      id: {
        subject: "Verifikasi permintaan data · Yula Lab",
        heading: "Verifikasi permintaan data Anda",
        paragraphs: ["Tindakan ini mengonfirmasi bahwa alamat email pada permintaan adalah milik Anda."],
        action: "Verifikasi permintaan",
      },
      hi: {
        subject: "डेटा संबंधी अनुरोध का सत्यापन · Yula Lab",
        heading: "अपने डेटा संबंधी अनुरोध का सत्यापन करें",
        paragraphs: ["यह कार्रवाई पुष्टि करती है कि अनुरोध का ईमेल पता आपका है।"],
        action: "अनुरोध का सत्यापन करें",
      },
      "zh-Hans": {
        subject: "确认数据请求 · Yula Lab",
        heading: "确认您的数据请求",
        paragraphs: ["此操作用于确认请求中的邮箱地址属于您。"],
        action: "确认请求",
      },
    },
  }),
}) satisfies Readonly<Record<PersonMail, unknown>>;

/**
 * `verificationUrl` is the queue's link in the process language, the one the
 * provider's template gets. Our own text opens the same page with the same
 * token, in the language of the mail.
 */
export function renderDataRequestVerification(
  stored: ProcessLocale, verificationUrl: string, display?: string | null,
): RenderedMail {
  if (!isProcessLocale(stored)) throw new MailTemplateError("language");
  const definition = PROCESS_MAILS.data_request_verification;
  const { page } = definition.variables.verificationUrl;
  const queued = `${mailPageUrl(stored, page)}#`;
  if (typeof verificationUrl !== "string" || !verificationUrl.startsWith(queued)) throw new MailTemplateError("verificationUrl");
  const locale = personMailLocale(stored, display);
  return renderMail(definition, locale, {
    verificationUrl: `${mailPageUrl(locale, page)}#${verificationUrl.slice(queued.length)}`,
  });
}

/**
 * Each mail to a person with its own values: a new one does not compile until it is here. The request type
 * (`access`, `delete`, `correct`) is left out on purpose: it is a code word, not a word of the person's language.
 */
export const RENDER_PERSON_MAIL: Readonly<Record<
  PersonMail, (stored: ProcessLocale, data: Record<string, string>, display?: string | null) => RenderedMail
>> = {
  data_request_verification: (stored, data, display) => renderDataRequestVerification(stored, data.verificationUrl, display),
};

/** Off unless exactly "1": then our own text is sent instead of the provider's stored template. */
export function siteMailTextEnabled(): boolean {
  return process.env.MAIL_SITE_TEXT_ENABLED === "1";
}
