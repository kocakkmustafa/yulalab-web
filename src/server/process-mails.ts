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
 * (`data_requests.display_locale`, YL-065 b), handed over by `mail.ts`. Every
 * page language has its own text, so none is narrowed; an absent or unknown one
 * is ignored and the mail stays in the process language.
 */
export function personMailLocale(stored: ProcessLocale, display?: string | null): PersonMailLocale {
  return isLocale(display) ? display : stored;
}

const define = <const V extends MailVariables>(definition: MailDefinition<V, PersonMailLocale>) => definition;

/**
 * Every mail to a person, in every language of PERSON_MAIL_LOCALES. A new
 * event type or a new language does not compile until its texts are here.
 *
 * Subject, heading, second paragraph and button are the published sentences of the
 * page the link opens (src/data/verification-copy.ts). The other three exist only in
 * the mail: they are true for a mail whose link opens a page with a button of its own
 * and works VERIFICATION_WINDOW_HOURS long (tests/process-mails-languages.test.ts).
 * The wording that leaves today is stored at the provider and was never recorded here,
 * so this text is sent only with MAIL_SITE_TEXT_ENABLED=1 (docs/operations/process-mails.md).
 */
export const PROCESS_MAILS = Object.freeze({
  data_request_verification: define({
    variables: {
      verificationUrl: { kind: "link", page: "/data-request/verify", fragment: /^token=[0-9a-f]{104}$/ },
    },
    action: "verificationUrl",
    texts: {
      tr: {
        subject: "Veri talebinizi doğrulayın · Yula Lab",
        heading: "Veri talebinizi doğrulayın",
        paragraphs: [
          "Bu e-postadaki bağlantı yalnızca bir sayfa açar. Doğrulamayı tamamlamak için o sayfadaki “Talebi doğrula” düğmesine basın.",
          "Bu işlem, talepteki e-posta adresinin size ait olduğunu doğrular.",
          "Bağlantı 24 saat geçerlidir.",
          "Bu talebi siz yapmadıysanız bu e-postayı yok sayabilirsiniz.",
        ],
        action: "Talebi doğrula",
      },
      en: {
        subject: "Verify data request · Yula Lab",
        heading: "Verify your data request",
        paragraphs: [
          "The link in this email only opens a page. To finish, press “Verify request” on that page.",
          "This action confirms that the email address on the request belongs to you.",
          "The link is valid for 24 hours.",
          "If you did not make this request, you can ignore this email.",
        ],
        action: "Verify request",
      },
      "es-419": {
        subject: "Verifica tu solicitud de datos · Yula Lab",
        heading: "Verifica tu solicitud de datos",
        paragraphs: [
          "El enlace de este correo solo abre una página. Para terminar, presiona “Verificar solicitud” en esa página.",
          "Esta acción confirma que la dirección de correo de la solicitud te pertenece.",
          "El enlace es válido por 24 horas.",
          "Si no hiciste esta solicitud, puedes ignorar este correo.",
        ],
        action: "Verificar solicitud",
      },
      "pt-BR": {
        subject: "Verifique sua solicitação de dados · Yula Lab",
        heading: "Verifique sua solicitação de dados",
        paragraphs: [
          "O link deste e-mail apenas abre uma página. Para concluir, pressione “Verificar solicitação” nessa página.",
          "Esta ação confirma que o endereço de e-mail da solicitação pertence a você.",
          "O link é válido por 24 horas.",
          "Se você não fez esta solicitação, pode ignorar este e-mail.",
        ],
        action: "Verificar solicitação",
      },
      de: {
        subject: "Datenanfrage bestätigen · Yula Lab",
        heading: "Bestätigen Sie Ihre Datenanfrage",
        paragraphs: [
          "Der Link in dieser E-Mail öffnet nur eine Seite. Klicken Sie zum Abschluss auf der geöffneten Seite auf die Schaltfläche „Anfrage bestätigen“.",
          "Diese Aktion bestätigt, dass die E-Mail-Adresse der Anfrage Ihnen gehört.",
          "Der Link ist 24 Stunden gültig.",
          "Wenn Sie diese Anfrage nicht gestellt haben, können Sie diese E-Mail ignorieren.",
        ],
        action: "Anfrage bestätigen",
      },
      fr: {
        subject: "Vérifiez votre demande relative aux données · Yula Lab",
        heading: "Vérifiez votre demande relative aux données",
        paragraphs: [
          "Le lien de cet e-mail ouvre seulement une page. Pour terminer, appuyez sur le bouton «\u00a0Vérifier la demande\u00a0» de la page ouverte.",
          "Cette action confirme que l’adresse e-mail associée à la demande vous appartient.",
          "Le lien est valable pendant 24 heures.",
          "Si vous n’avez pas fait cette demande, vous pouvez ignorer cet e-mail.",
        ],
        action: "Vérifier la demande",
      },
      it: {
        subject: "Verifica la richiesta sui dati · Yula Lab",
        heading: "Verifica la tua richiesta sui dati",
        paragraphs: [
          "Il link in questa e-mail apre solo una pagina. Per completare la verifica, premi “Verifica la richiesta” in quella pagina.",
          "Questa azione conferma che l'indirizzo e-mail della richiesta appartiene a te.",
          "Il link è valido per 24 ore.",
          "Se non hai fatto questa richiesta, puoi ignorare questa e-mail.",
        ],
        action: "Verifica la richiesta",
      },
      pl: {
        subject: "Potwierdź wniosek dotyczący danych · Yula Lab",
        heading: "Potwierdź wniosek dotyczący danych",
        paragraphs: [
          "Link w tym e-mailu tylko otwiera stronę. Aby dokończyć weryfikację, naciśnij na otwartej stronie przycisk „Potwierdź wniosek”.",
          "Ta czynność potwierdza, że adres e-mail podany we wniosku należy do Ciebie.",
          "Link jest ważny przez 24 godziny.",
          "Jeśli ten wniosek nie pochodzi od Ciebie, możesz zignorować ten e-mail.",
        ],
        action: "Potwierdź wniosek",
      },
      ar: {
        subject: "أكّد طلب بياناتك · Yula Lab",
        heading: "أكّد طلب بياناتك",
        paragraphs: [
          "الرابط في هذه الرسالة يفتح صفحة فقط. لإكمال التأكيد، اضغط على «تأكيد الطلب» في تلك الصفحة.",
          "يؤكد هذا الإجراء أن عنوان البريد الإلكتروني الوارد في الطلب يخصك.",
          "الرابط صالح لمدة 24 ساعة.",
          "إذا لم تقدّم هذا الطلب، فيمكنك تجاهل هذه الرسالة.",
        ],
        action: "تأكيد الطلب",
      },
      ja: {
        subject: "データに関するご依頼の確認 · Yula Lab",
        heading: "データに関するご依頼を確認",
        paragraphs: [
          "このメールのリンクは、ページを開くだけです。確認を完了するには、開いたページで「依頼を確認」を押してください。",
          "この操作で、ご依頼に使われたメールアドレスがご本人のものであることを確認します。",
          "リンクの有効期間は24時間です。",
          "このご依頼に心当たりがない場合は、このメールを無視してください。",
        ],
        action: "依頼を確認",
      },
      ko: {
        subject: "데이터 요청 확인 · Yula Lab",
        heading: "데이터 요청 확인",
        paragraphs: [
          "이 이메일의 링크는 페이지를 열기만 합니다. 확인을 완료하려면 열린 페이지에서 “요청 확인” 버튼을 눌러 주세요.",
          "이 작업은 요청에 사용한 이메일 주소가 본인 소유임을 확인합니다.",
          "링크는 24시간 동안 유효합니다.",
          "이 요청을 하지 않으셨다면 이 이메일을 무시하셔도 됩니다.",
        ],
        action: "요청 확인",
      },
      id: {
        subject: "Verifikasi permintaan data · Yula Lab",
        heading: "Verifikasi permintaan data Anda",
        paragraphs: [
          "Tautan di email ini hanya membuka sebuah halaman. Untuk menyelesaikan verifikasi, tekan “Verifikasi permintaan” di halaman tersebut.",
          "Tindakan ini mengonfirmasi bahwa alamat email pada permintaan adalah milik Anda.",
          "Tautan berlaku selama 24 jam.",
          "Jika Anda tidak membuat permintaan ini, Anda dapat mengabaikan email ini.",
        ],
        action: "Verifikasi permintaan",
      },
      hi: {
        subject: "डेटा संबंधी अनुरोध का सत्यापन · Yula Lab",
        heading: "अपने डेटा संबंधी अनुरोध का सत्यापन करें",
        paragraphs: [
          "इस ईमेल का लिंक केवल एक पेज खोलता है। सत्यापन पूरा करने के लिए उस पेज पर “अनुरोध का सत्यापन करें” बटन दबाएँ।",
          "इस कार्रवाई से पुष्टि होती है कि अनुरोध में दिया गया ईमेल पता आपका है।",
          "लिंक 24 घंटे तक मान्य है।",
          "यदि आपने यह अनुरोध नहीं किया है, तो आप इस ईमेल को अनदेखा कर सकते हैं।",
        ],
        action: "अनुरोध का सत्यापन करें",
      },
      "zh-Hans": {
        subject: "确认数据请求 · Yula Lab",
        heading: "确认您的数据请求",
        paragraphs: [
          "此邮件中的链接只会打开一个页面。要完成确认，请在该页面上点击“确认请求”。",
          "此操作用于确认请求中的邮箱地址属于您。",
          "链接在 24 小时内有效。",
          "如果您没有提出此请求，可以忽略此邮件。",
        ],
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
