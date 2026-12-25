import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GET as verificationPage } from "@/app/[locale]/data-request/verify/route";
import { VERIFICATION_COPY } from "@/data/verification-copy";
import { SUPPORTED_LOCALES, type Locale } from "@/i18n/locales";
import { PROCESS_LOCALES, type ProcessLocale } from "@/i18n/process-locale";
import { formatNumber } from "@/lib/locale-format";
import { dataRequestVerificationUrl } from "@/server/data-request-token";
import { VERIFICATION_WINDOW_HOURS } from "@/server/data-requests";
import { sendgridTransport } from "@/server/mail";
import { APPROVED_MAIL_IDENTITY } from "@/server/mail-identity";
import {
  PERSON_MAIL_LOCALES, personMailLocale, PROCESS_MAILS, RENDER_PERSON_MAIL, renderDataRequestVerification,
} from "@/server/process-mails";
import { FAKE_TEMPLATE_IDS, installFakeTemplateIds } from "./helpers/fake-template-ids";

installFakeTemplateIds();
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** YL-067 b, YL-068: subject, plain text, HTML, link and page in one language. All values here are made up. */
const TOKEN = "cd".repeat(52);
/** Written out: page language to the language of our own mail text. Since YL-068 none falls back to English. */
const EXPECTED: Record<Locale, Locale> = {
  tr: "tr", en: "en", "es-419": "es-419", "pt-BR": "pt-BR", de: "de", fr: "fr", it: "it", pl: "pl",
  ar: "ar", ja: "ja", ko: "ko", id: "id", hi: "hi", "zh-Hans": "zh-Hans",
};
const ALL = ["tr", "en", "es-419", "pt-BR", "de", "fr", "it", "pl", "ar", "ja", "ko", "id", "hi", "zh-Hans"] as const;
const direction = (locale: Locale) => (locale === "ar" ? "rtl" : "ltr");
/** Read by hand, one by one, not taken from the page: the same wrong language in page and mail is red too. tr, en: GOLDEN in mail-render.test.ts. */
const READ = {
  "es-419": ["Verifica tu solicitud de datos", "Esta acción confirma que la dirección de correo de la solicitud te pertenece.", "Verificar solicitud"],
  "pt-BR": ["Verifique sua solicitação de dados", "Esta ação confirma que o endereço de e-mail da solicitação pertence a você.", "Verificar solicitação"],
  de: ["Bestätigen Sie Ihre Datenanfrage", "Diese Aktion bestätigt, dass die E-Mail-Adresse der Anfrage Ihnen gehört.", "Anfrage bestätigen"],
  fr: ["Vérifiez votre demande relative aux données", "Cette action confirme que l’adresse e-mail associée à la demande vous appartient.", "Vérifier la demande"],
  it: ["Verifica la tua richiesta sui dati", "Questa azione conferma che l'indirizzo e-mail della richiesta appartiene a te.", "Verifica la richiesta"],
  pl: ["Potwierdź wniosek dotyczący danych", "Ta czynność potwierdza, że adres e-mail podany we wniosku należy do Ciebie.", "Potwierdź wniosek"],
  ar: ["أكّد طلب بياناتك", "يؤكد هذا الإجراء أن عنوان البريد الإلكتروني الوارد في الطلب يخصك.", "تأكيد الطلب"],
  ja: ["データに関するご依頼を確認", "この操作で、ご依頼に使われたメールアドレスがご本人のものであることを確認します。", "依頼を確認"],
  ko: ["데이터 요청 확인", "이 작업은 요청에 사용한 이메일 주소가 본인 소유임을 확인합니다.", "요청 확인"],
  id: ["Verifikasi permintaan data Anda", "Tindakan ini mengonfirmasi bahwa alamat email pada permintaan adalah milik Anda.", "Verifikasi permintaan"],
  hi: ["अपने डेटा संबंधी अनुरोध का सत्यापन करें", "इस कार्रवाई से पुष्टि होती है कि अनुरोध में दिया गया ईमेल पता आपका है।", "अनुरोध का सत्यापन करें"],
  "zh-Hans": ["确认您的数据请求", "此操作用于确认请求中的邮箱地址属于您。", "确认请求"],
} as const;
/** The subjects of YL-068, read by hand as well. */
const READ_SUBJECT = {
  ar: "أكّد طلب بياناتك · Yula Lab", ja: "データに関するご依頼の確認 · Yula Lab", ko: "데이터 요청 확인 · Yula Lab",
  id: "Verifikasi permintaan data · Yula Lab", hi: "डेटा संबंधी अनुरोध का सत्यापन · Yula Lab", "zh-Hans": "确认数据请求 · Yula Lab",
} as const;
/** The three sentences only the mail has, written out: press the button on the page, how long the link works, not asked for. */
const READ_MAIL_ONLY: Record<Locale, readonly [press: string, hours: string, ignore: string]> = {
  tr: [
    "Bu e-postadaki bağlantı yalnızca bir sayfa açar. Doğrulamayı tamamlamak için o sayfadaki “Talebi doğrula” düğmesine basın.",
    "Bağlantı 24 saat geçerlidir.",
    "Bu talebi siz yapmadıysanız bu e-postayı yok sayabilirsiniz.",
  ],
  en: [
    "The link in this email only opens a page. To finish, press “Verify request” on that page.",
    "The link is valid for 24 hours.",
    "If you did not make this request, you can ignore this email.",
  ],
  "es-419": [
    "El enlace de este correo solo abre una página. Para terminar, presiona “Verificar solicitud” en esa página.",
    "El enlace es válido por 24 horas.",
    "Si no hiciste esta solicitud, puedes ignorar este correo.",
  ],
  "pt-BR": [
    "O link deste e-mail apenas abre uma página. Para concluir, pressione “Verificar solicitação” nessa página.",
    "O link é válido por 24 horas.",
    "Se você não fez esta solicitação, pode ignorar este e-mail.",
  ],
  de: [
    "Der Link in dieser E-Mail öffnet nur eine Seite. Klicken Sie zum Abschluss auf der geöffneten Seite auf die Schaltfläche „Anfrage bestätigen“.",
    "Der Link ist 24 Stunden gültig.",
    "Wenn Sie diese Anfrage nicht gestellt haben, können Sie diese E-Mail ignorieren.",
  ],
  fr: [
    "Le lien de cet e-mail ouvre seulement une page. Pour terminer, appuyez sur le bouton «\u00a0Vérifier la demande\u00a0» de la page ouverte.",
    "Le lien est valable pendant 24 heures.",
    "Si vous n’avez pas fait cette demande, vous pouvez ignorer cet e-mail.",
  ],
  it: [
    "Il link in questa e-mail apre solo una pagina. Per completare la verifica, premi “Verifica la richiesta” in quella pagina.",
    "Il link è valido per 24 ore.",
    "Se non hai fatto questa richiesta, puoi ignorare questa e-mail.",
  ],
  pl: [
    "Link w tym e-mailu tylko otwiera stronę. Aby dokończyć weryfikację, naciśnij na otwartej stronie przycisk „Potwierdź wniosek”.",
    "Link jest ważny przez 24 godziny.",
    "Jeśli ten wniosek nie pochodzi od Ciebie, możesz zignorować ten e-mail.",
  ],
  ar: [
    "الرابط في هذه الرسالة يفتح صفحة فقط. لإكمال التأكيد، اضغط على «تأكيد الطلب» في تلك الصفحة.",
    "الرابط صالح لمدة 24 ساعة.",
    "إذا لم تقدّم هذا الطلب، فيمكنك تجاهل هذه الرسالة.",
  ],
  ja: [
    "このメールのリンクは、ページを開くだけです。確認を完了するには、開いたページで「依頼を確認」を押してください。",
    "リンクの有効期間は24時間です。",
    "このご依頼に心当たりがない場合は、このメールを無視してください。",
  ],
  ko: [
    "이 이메일의 링크는 페이지를 열기만 합니다. 확인을 완료하려면 열린 페이지에서 “요청 확인” 버튼을 눌러 주세요.",
    "링크는 24시간 동안 유효합니다.",
    "이 요청을 하지 않으셨다면 이 이메일을 무시하셔도 됩니다.",
  ],
  id: [
    "Tautan di email ini hanya membuka sebuah halaman. Untuk menyelesaikan verifikasi, tekan “Verifikasi permintaan” di halaman tersebut.",
    "Tautan berlaku selama 24 jam.",
    "Jika Anda tidak membuat permintaan ini, Anda dapat mengabaikan email ini.",
  ],
  hi: [
    "इस ईमेल का लिंक केवल एक पेज खोलता है। सत्यापन पूरा करने के लिए उस पेज पर “अनुरोध का सत्यापन करें” बटन दबाएँ।",
    "लिंक 24 घंटे तक मान्य है।",
    "यदि आपने यह अनुरोध नहीं किया है, तो आप इस ईमेल को अनदेखा कर सकते हैं।",
  ],
  "zh-Hans": [
    "此邮件中的链接只会打开一个页面。要完成确认，请在该页面上点击“确认请求”。",
    "链接在 24 小时内有效。",
    "如果您没有提出此请求，可以忽略此邮件。",
  ],
};
/** The four paragraphs in their order: "This action" must follow the sentence about the button on the page. */
const paragraphsOf = (locale: Locale, intro: string) => {
  const [press, hours, ignore] = READ_MAIL_ONLY[locale];
  return [press, intro, hours, ignore];
};
const link = (locale: string) => `https://yulalab.com/${locale}/data-request/verify#token=${TOKEN}`;
const mailIn = (display: string) => renderDataRequestVerification("en", link("en"), display);
const unescape = (html: string) => html.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"')
  .replaceAll("&#39;", "'").replaceAll("&amp;", "&");
const between = (html: string, tag: string) => unescape(new RegExp(`<${tag}[^>]*>([^<]*)</${tag}>`).exec(html)?.[1] ?? "");

it("has exactly the 14 page languages, each with its own words", () => {
  expect([...PERSON_MAIL_LOCALES].sort()).toEqual([...ALL].sort());
  const { texts } = PROCESS_MAILS.data_request_verification;
  expect(Object.keys(texts).sort()).toEqual([...ALL].sort());
  for (const place of ["subject", "heading", "action"] as const) {
    expect(new Set(ALL.map((locale) => texts[locale][place])).size).toBe(ALL.length);
  }
  expect(new Set(ALL.map((locale) => texts[locale].paragraphs.join())).size).toBe(ALL.length);
});

describe.each(ALL)("the mail in %s", (locale) => {
  const mail = mailIn(locale);
  const copy = VERIFICATION_COPY[locale];

  it("is the published text of that page, with the link to that page", () => {
    expect(mail.locale).toBe(locale);
    expect(mail.subject).toBe(copy.title);
    expect(mail.text).toBe([copy.heading, ...paragraphsOf(locale, copy.intro), `${copy.button}\n${link(locale)}`, "Yula Lab"].join("\n\n") + "\n");
    expect([...mail.html.matchAll(/href="([^"]*)"/g)].map(([, url]) => url)).toEqual([link(locale), link(locale)]);
  });

  it("says the same in plain text and HTML, and names the language in the HTML", () => {
    expect([...mail.html.matchAll(/ lang="([^"]*)" dir="([^"]*)"/g)].map(([, lang, dir]) => [lang, dir]))
      .toEqual([[locale, direction(locale)], [locale, direction(locale)]]);
    expect(between(mail.html, "title")).toBe(mail.subject);
    const visible = unescape(mail.html.replace(/<head>.*?<\/head>/s, "").replace(/<[^>]*>/g, "\n"));
    const lines = (value: string) => value.split("\n").map((line) => line.trim()).filter(Boolean);
    expect(lines(visible)).toEqual(lines(mail.text));
  });

  it("holds no key, variable, code word or unformatted number", () => {
    const words = `${mail.subject}\n${mail.text.replace(link(locale), "")}`;
    expect(words).not.toMatch(/[{}<>_]|undefined|null|verificationUrl|requestType/);
    expect(words).not.toMatch(/\b(?:access|delete|correct)\b/i);
    // The hours of the link are the only number.
    expect(words.match(/\p{N}+/gu)).toEqual([String(VERIFICATION_WINDOW_HOURS)]);
  });

  it("names the button of the page, the real lifetime of the link, and what to do if nobody asked", () => {
    const [press, hours, ignore] = READ_MAIL_ONLY[locale];
    const compact = (value: string) => value.replace(/\s/gu, "");
    expect(compact(press)).toMatch(new RegExp(`[“„«「]${compact(copy.button)}[”“»」]`, "u"));
    expect(compact(hours)).toContain(compact(formatNumber(VERIFICATION_WINDOW_HOURS, locale, { style: "unit", unit: "hour", unitDisplay: "long" })));
    const html = [...mail.html.matchAll(/<p>([^<]*)<\/p>/g)].map(([, sentence]) => unescape(sentence));
    expect(html).toEqual([press, copy.intro, hours, ignore, "Yula Lab"]);
    for (const sentence of [press, hours, ignore]) expect(mail.text.split("\n").filter((line) => line === sentence)).toHaveLength(1);
  });

  it("opens a page in the same language with the same words", async () => {
    const url = new URL(/https:\S+/.exec(mail.text)![0]);
    const [, prefix, ...rest] = url.pathname.split("/");
    expect(rest.join("/")).toBe("data-request/verify");
    const response = await verificationPage(new Request(url), { params: Promise.resolve({ locale: prefix }) });
    const page = await response.text();
    expect(page).toContain(`<html lang="${locale}" dir="${direction(locale)}">`);
    expect(between(page, "title")).toBe(mail.subject);
    const [heading, , paragraph, , , action] = mail.text.split(/\n+/);
    expect(between(page, "h1")).toBe(heading);
    expect(between(page.slice(page.indexOf("</h1>")), "p")).toBe(paragraph);
    expect(between(page.slice(page.indexOf('<button id="verify"')), "button")).toBe(action); // the English page also has the button that closes the language line
  });
});

it.each(Object.entries(READ) as [Locale, (typeof READ)[keyof typeof READ]][])("the words in %s are the ones that were read", (locale, [heading, paragraph, button]) => {
  expect(mailIn(locale).text).toBe(`${heading}\n\n${paragraphsOf(locale, paragraph).join("\n\n")}\n\n${button}\n${link(locale)}\n\nYula Lab\n`);
});

/** The letters each language is written in; the only other letters allowed are those of the brand. */
const SCRIPT = {
  ar: /^[\p{Script=Arabic}\p{M}]+$/u, ja: /^[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}ー]+$/u, ko: /^\p{Script=Hangul}+$/u,
  id: /^[a-z]+$/i, hi: /^\p{Script=Devanagari}+$/u, "zh-Hans": /^\p{Script=Han}+$/u,
} as const;

describe.each(Object.keys(SCRIPT) as (keyof typeof SCRIPT)[])("the script of %s", (locale) => {
  const mail = mailIn(locale);

  it("every sentence is in its own script", () => {
    const sentences = [mail.subject, ...mail.text.replace(link(locale), "").split("\n").filter((line) => line && line !== "Yula Lab")];
    expect(sentences).toHaveLength(7);
    for (const sentence of sentences) {
      expect(sentence.replace("Yula Lab", "").replace(/[^\p{L}\p{M}]/gu, "")).toMatch(SCRIPT[locale]);
    }
  });

  it("the subject is whole, in one Unicode form, and survives UTF-8", () => {
    expect(mail.subject.endsWith(" · Yula Lab")).toBe(true);
    expect(mail.subject).not.toMatch(/[…�\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u);
    expect(mail.subject.normalize("NFC")).toBe(mail.subject);
    expect(new TextDecoder("utf-8", { fatal: true }).decode(new TextEncoder().encode(mail.subject))).toBe(mail.subject);
    expect(mail.html).toContain('<meta charset="utf-8">');
  });

  it("text wraps inside the mail, and the address can break anywhere", () => {
    expect(mail.html).toContain(`overflow-wrap:anywhere;word-break:${locale === "ko" ? "keep-all" : "break-word"}`);
    expect(mail.html).not.toMatch(/nowrap|(?<!max-)width:\d/);
  });
});

it("Arabic: the address is a left-to-right line of its own, in HTML and plain text, and copies without hidden marks", () => {
  const mail = mailIn("ar");
  expect(mail.html).toContain(`<p dir="ltr" style="font-size:13px"><a href="${link("ar")}" style="color:#4f3181">${link("ar")}</a></p>`);
  expect(mail.text.split("\n")).toContain(link("ar"));
  expect(`${mail.subject}${mail.text}${mail.html}`).not.toMatch(/\p{Bidi_Control}/u);
});

it.each(Object.entries(READ_SUBJECT))("the subject in %s is the one that was read", (locale, subject) => {
  expect(mailIn(locale).subject).toBe(subject);
});

it("the time in the mail is the time the queue writes for the link", () => {
  const drain = readFileSync(path.resolve(import.meta.dirname, "../src/server/mail.ts"), "utf8");
  expect([...drain.matchAll(/verification_expires_at = COALESCE\(verification_expires_at, now\(\) \+ interval '([^']+)'\)/g)].map(([, time]) => time))
    .toEqual([`${VERIFICATION_WINDOW_HOURS} hours`]);
});

describe("which language: with and without the stored page language", () => {
  it.each(PROCESS_LOCALES)("without the column the mail stays in %s", (stored) => {
    for (const absent of [undefined, null]) {
      expect(personMailLocale(stored, absent)).toBe(stored);
      expect(renderDataRequestVerification(stored, link(stored), absent)).toEqual(renderDataRequestVerification(stored, link(stored)));
    }
    expect(renderDataRequestVerification(stored, link(stored)).locale).toBe(stored);
  });

  it.each(SUPPORTED_LOCALES)("with the column, page language %s", (display) => {
    for (const stored of PROCESS_LOCALES) {
      expect(personMailLocale(stored, display)).toBe(EXPECTED[display]);
      const mail = RENDER_PERSON_MAIL.data_request_verification(stored, { verificationUrl: link(stored) }, display);
      expect(mail.locale).toBe(EXPECTED[display]);
      expect(mail.text).toContain(`${link(EXPECTED[display])}\n`);
    }
  });

  it.each(["", "DE", "de-AT", "pt", "es", "xx", "__proto__", "constructor", " de"])("an unknown stored value %j is not guessed", (display) => {
    for (const stored of PROCESS_LOCALES) expect(personMailLocale(stored, display)).toBe(stored);
  });

  it.each([7, true, {}, ["ar"], Object("ar")])("a stored value that is not a string (%j) is not guessed", (display) => {
    expect(personMailLocale("tr", display as unknown as string)).toBe("tr");
  });

  it.each([
    ["de", link("de"), "de"], ["en", link("de"), "de"], ["en", link("tr"), "en"], ["en", `${link("en")}0`, "de"], ["en", `${link("en")}#x`, "de"],
    ["en", link("en").replace("yulalab.com", "yulalab.com.evil.example"), "de"], ["en", undefined, "de"],
  ])("refuses stored %j with the link %j and logs nothing", (stored, url, display) => {
    const logs = (["log", "info", "warn", "error", "debug"] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => {}));
    mailIn("de");
    const error = (() => {
      try { return renderDataRequestVerification(stored as ProcessLocale, url as string, display); } catch (caught) { return caught; }
    })();
    expect(error).toMatchObject({ name: "MailTemplateError" });
    expect(String(error)).not.toContain(TOKEN);
    for (const log of logs) expect(log).not.toHaveBeenCalled();
  });
});

describe.each(PROCESS_LOCALES)("what leaves for a row stored in %s", (locale) => {
  const send = async (requestType: string, displayLocale: string | null = null) => {
    for (const [key, value] of Object.entries(FAKE_TEMPLATE_IDS)) vi.stubEnv(key, value);
    const fetchImpl = vi.fn(async (_url: unknown, _init?: RequestInit) => new Response("", { status: 202 }));
    await sendgridTransport("SG.key", APPROVED_MAIL_IDENTITY, fetchImpl as unknown as typeof fetch).send({
      outboxId: "11111111-1111-4111-8111-111111111111", eventType: "data_request_verification", to: "ada@example.com", locale,
      displayLocale, data: { requestType, verificationUrl: dataRequestVerificationUrl(TOKEN, locale) },
    });
    return String(fetchImpl.mock.calls[0][1]?.body);
  };

  it.each([null, "de", "ar", "xx"])("switch off, page language %j: byte for byte the request from before", async (display) => {
    vi.stubEnv("MAIL_SITE_TEXT_ENABLED", undefined);
    const template = FAKE_TEMPLATE_IDS[`SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_${locale === "tr" ? "TR" : "EN"}`];
    expect(await send("delete", display)).toBe(
      '{"personalizations":[{"to":[{"email":"ada@example.com"}],"custom_args":{"yulalab_outbox_id":"11111111-1111-4111-8111-111111111111"},'
      + `"dynamic_template_data":{"requestType":"delete","verificationUrl":"${link(locale)}"}}],`
      + '"from":{"email":"yula@yulalab.com","name":"Yula Lab"},"reply_to":{"email":"yula@yulalab.com"},'
      + `"template_id":"${template}",`
      + '"tracking_settings":{"click_tracking":{"enable":false,"enable_text":false},"open_tracking":{"enable":false}}}',
    );
  });

  it.each([[null, locale], ["xx", locale], ["de", "de"], ["fr", "fr"]] as const)("switch on, page language %j: the mail is in %s", async (display, expected) => {
    vi.stubEnv("MAIL_SITE_TEXT_ENABLED", "1");
    const body = JSON.parse(await send("delete", display));
    expect(body.subject).toBe(VERIFICATION_COPY[expected].title);
    expect(body.content[0].value).toContain(`${link(expected)}\n`);
  });

  it("switch on: the code word of the request type is nowhere in it", async () => {
    vi.stubEnv("MAIL_SITE_TEXT_ENABLED", "1");
    const bodies = await Promise.all(["access", "delete", "correct"].map((type) => send(type)));
    expect(new Set(bodies).size).toBe(1);
    expect(bodies[0]).not.toMatch(/requestType|\b(?:access|delete|correct)\b/);
  });
});
