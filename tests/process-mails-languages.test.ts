import { afterEach, describe, expect, it, vi } from "vitest";
import { GET as verificationPage } from "@/app/[locale]/data-request/verify/route";
import { VERIFICATION_COPY } from "@/data/verification-copy";
import { SUPPORTED_LOCALES, type Locale } from "@/i18n/locales";
import { PROCESS_LOCALES, type ProcessLocale } from "@/i18n/process-locale";
import { dataRequestVerificationUrl } from "@/server/data-request-token";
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

/** YL-067 b: subject, plain text, HTML, link and page in one language. All values here are made up. */
const TOKEN = "cd".repeat(32);
/** Written out: page language to the language of our own mail text. The last six are YL-068. */
const EXPECTED: Record<Locale, Locale> = {
  tr: "tr", en: "en", "es-419": "es-419", "pt-BR": "pt-BR", de: "de", fr: "fr", it: "it", pl: "pl",
  ar: "en", ja: "en", ko: "en", id: "en", hi: "en", "zh-Hans": "en",
};
const EIGHT = ["tr", "en", "es-419", "pt-BR", "de", "fr", "it", "pl"] as const;
/** Read by hand, one by one, not taken from the page: the same wrong language in page and mail is red too. tr, en: GOLDEN in mail-render.test.ts. */
const READ = {
  "es-419": ["Verifica tu solicitud de datos", "Esta acción confirma que la dirección de correo de la solicitud te pertenece.", "Verificar solicitud"],
  "pt-BR": ["Verifique sua solicitação de dados", "Esta ação confirma que o endereço de e-mail da solicitação pertence a você.", "Verificar solicitação"],
  de: ["Bestätigen Sie Ihre Datenanfrage", "Diese Aktion bestätigt, dass die E-Mail-Adresse der Anfrage Ihnen gehört.", "Anfrage bestätigen"],
  fr: ["Vérifiez votre demande relative aux données", "Cette action confirme que l’adresse e-mail associée à la demande vous appartient.", "Vérifier la demande"],
  it: ["Verifica la tua richiesta sui dati", "Questa azione conferma che l'indirizzo e-mail della richiesta appartiene a te.", "Verifica la richiesta"],
  pl: ["Potwierdź wniosek dotyczący danych", "Ta czynność potwierdza, że adres e-mail podany we wniosku należy do Ciebie.", "Potwierdź wniosek"],
} as const;
const link = (locale: string) => `https://yulalab.com/${locale}/data-request/verify#token=${TOKEN}`;
const mailIn = (display: string) => renderDataRequestVerification("en", link("en"), display);
const unescape = (html: string) => html.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"')
  .replaceAll("&#39;", "'").replaceAll("&amp;", "&");
const between = (html: string, tag: string) => unescape(new RegExp(`<${tag}[^>]*>([^<]*)</${tag}>`).exec(html)?.[1] ?? "");

it("has exactly the eight languages, each with its own words", () => {
  expect(PERSON_MAIL_LOCALES).toEqual(EIGHT);
  const { texts } = PROCESS_MAILS.data_request_verification;
  expect(Object.keys(texts).sort()).toEqual([...EIGHT].sort());
  for (const place of ["subject", "heading", "action"] as const) {
    expect(new Set(EIGHT.map((locale) => texts[locale][place])).size).toBe(EIGHT.length);
  }
  expect(new Set(EIGHT.map((locale) => texts[locale].paragraphs.join())).size).toBe(EIGHT.length);
});

describe.each(EIGHT)("the mail in %s", (locale) => {
  const mail = mailIn(locale);
  const copy = VERIFICATION_COPY[locale];

  it("is the published text of that page, with the link to that page", () => {
    expect(mail.locale).toBe(locale);
    expect(mail.subject).toBe(copy.title);
    expect(mail.text).toBe([copy.heading, copy.intro, `${copy.button}\n${link(locale)}`, "Yula Lab"].join("\n\n") + "\n");
    expect([...mail.html.matchAll(/href="([^"]*)"/g)].map(([, url]) => url)).toEqual([link(locale), link(locale)]);
  });

  it("says the same in plain text and HTML, and names the language in the HTML", () => {
    expect([...mail.html.matchAll(/ lang="([^"]*)" dir="([^"]*)"/g)].map(([, lang, dir]) => [lang, dir]))
      .toEqual([[locale, "ltr"], [locale, "ltr"]]);
    expect(between(mail.html, "title")).toBe(mail.subject);
    const visible = unescape(mail.html.replace(/<head>.*?<\/head>/s, "").replace(/<[^>]*>/g, "\n"));
    const lines = (value: string) => value.split("\n").map((line) => line.trim()).filter(Boolean);
    expect(lines(visible)).toEqual(lines(mail.text));
  });

  it("holds no key, variable, code word or unformatted number", () => {
    const words = `${mail.subject}\n${mail.text.replace(link(locale), "")}`;
    expect(words).not.toMatch(/[{}<>_]|undefined|null|verificationUrl|requestType/);
    expect(words).not.toMatch(/\b(?:access|delete|correct)\b/i);
    // A number or date must come through src/lib/locale-format.ts; there is none today.
    expect(words).not.toMatch(/\p{N}/u);
  });

  it("opens a page in the same language with the same words", async () => {
    const url = new URL(/https:\S+/.exec(mail.text)![0]);
    const [, prefix, ...rest] = url.pathname.split("/");
    expect(rest.join("/")).toBe("data-request/verify");
    const response = await verificationPage(new Request(url), { params: Promise.resolve({ locale: prefix }) });
    const page = await response.text();
    expect(page).toContain(`<html lang="${locale}" dir="ltr">`);
    expect(between(page, "title")).toBe(mail.subject);
    const [heading, paragraph, action] = mail.text.split(/\n+/);
    expect(between(page, "h1")).toBe(heading);
    expect(between(page.slice(page.indexOf("</h1>")), "p")).toBe(paragraph);
    expect(between(page, "button")).toBe(action);
  });
});

it.each(Object.entries(READ))("the words in %s are the ones that were read", (locale, [heading, paragraph, button]) => {
  expect(mailIn(locale).text).toBe(`${heading}\n\n${paragraph}\n\n${button}\n${link(locale)}\n\nYula Lab\n`);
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
      + '"from":{"email":"yula@yulalab.com","name":"YULALAB"},"reply_to":{"email":"yula@yulalab.com"},'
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
