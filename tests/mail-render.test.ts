import { readFileSync } from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProcessLocale } from "@/i18n/process-locale";
import middleware from "@/middleware";
import { VERIFICATION_COPY } from "@/data/verification-copy";
import { dataRequestVerificationUrl } from "@/server/data-request-token";
import { MailProviderRejectionError, sendgridTransport, type MailMessage } from "@/server/mail";
import { APPROVED_MAIL_IDENTITY } from "@/server/mail-identity";
import {
  MAIL_TEXT_LIMITS, type MailDefinition, mailPageUrl, type MailTexts, MailTemplateError, renderMail,
} from "@/server/mail-render";
import { PERSON_MAIL_LOCALES, type PersonMailLocale, PROCESS_MAILS, renderDataRequestVerification } from "@/server/process-mails";
import { FAKE_TEMPLATE_IDS, installFakeTemplateIds } from "./helpers/fake-template-ids";

// As in locale-routing.test.ts; the real language choice is in e2e/data-request-verification.spec.ts.
vi.mock("next-intl/middleware", () => ({ default: () => () => new Response(null, { status: 209 }) }));
installFakeTemplateIds();

/** YL-067 a: one safe template for every mail to a person outside. All values here are made up. */
const TOKEN = "ab".repeat(32);

/** A made-up mail with everything today's mail does not have: free text in every place, and Arabic. */
const page = (locale: "en" | "ar") => `${mailPageUrl(locale, "/contact")}#id=7`;
const texts = (over: Partial<MailTexts> = {}): MailTexts => ({
  subject: "Note from {name}", heading: "Hello {name}", paragraphs: ["{name} wrote: {message}"], action: "Open", ...over,
});
const variables = {
  name: { kind: "text", max: 20 }, message: { kind: "text", max: 60 }, url: { kind: "link", page: "/contact", fragment: /id=\d+/ },
} as const;
const sample = (over: Partial<MailTexts> = {}) =>
  ({ variables, action: "url", texts: { en: texts(over), ar: texts(over) } }) satisfies MailDefinition<typeof variables, "en" | "ar">;
const render = (values: { name?: string; message?: string; url?: string }, locale: "en" | "ar" = "en") =>
  renderMail(sample(), locale, { name: "Ada", message: "Hi", url: page(locale), ...values });

describe("a hostile value stays a value", () => {
  it("HTML is text in the HTML part and unchanged in subject and plain text", () => {
    const mail = render({ name: `<b>"O'x"&`, message: "</p><script>alert(1)</script><img src=x>" });
    expect(mail.subject).toBe(`Note from <b>"O'x"&`);
    expect(mail.text).toContain("wrote: </p><script>alert(1)</script><img src=x>");
    expect(mail.html).toContain("<title>Note from &lt;b&gt;&quot;O&#39;x&quot;&amp;</title>");
    expect(mail.html).toContain("<bdi>&lt;/p&gt;&lt;script&gt;alert(1)&lt;/script&gt;&lt;img src=x&gt;</bdi>");
    expect(mail.html).not.toMatch(/<script|<img|<b>/);
  });

  it.each(["\r\n", "\n", "\r", "\u0085", "\u2028", "\u2029", "\u000b", "\u0000"])("a line break %j enters neither a header nor a line", (br) => {
    const mail = render({ name: `Ada${br}Bcc: x@y.z`, message: `one${br}${br}two` });
    expect(mail.subject).toBe("Note from Ada Bcc: x@y.z");
    expect(mail.text).toContain("wrote: one two\n");
    expect(mail.html).toContain("<bdi>one two</bdi>");
  });

  it("direction marks are removed, right-to-left text is isolated", () => {
    expect(render({ name: "a\u202egpj.exe\u2066\u200f" }).subject).toBe("Note from agpj.exe");
    expect(render({ name: "ليلى" }).subject).toBe("Note from \u2068ليلى\u2069");
    expect(render({ name: "ليلى" }).html).toContain("Hello <bdi>ليلى</bdi>");
  });

  it("a very long value is cut between visible characters, also in one long word", () => {
    const family = "👩‍👩‍👧‍👦";
    expect(render({ name: family.repeat(20) }).subject).toBe(`Note from ${family.repeat(20)}`);
    expect(render({ name: family.repeat(21) }).subject).toBe(`Note from ${family.repeat(19)}…`);
    expect(render({ message: "x".repeat(100_000) }).text).toContain(`wrote: ${"x".repeat(59)}…\n`);
    const marks = render({ name: `a${"\u0301".repeat(50_000)}` });
    expect(marks.subject.length).toBeLessThan(400);
    expect(render({ name: `x\ud83d` }).subject.isWellFormed()).toBe(true);
  });

  it("the sentence of a translator is text too", () => {
    const mail = renderMail(sample({ heading: "A < B & <i>{name}</i>" }), "en", { name: "Ada", message: "Hi", url: page("en") });
    expect(mail.html).toContain("A &lt; B &amp; &lt;i&gt;<bdi>Ada</bdi>&lt;/i&gt;</h1>");
  });

  it("a careless link rule lets no quote through and keeps no state", () => {
    const rule = (fragment: RegExp) => ({ ...sample(), variables: { ...variables, url: { ...variables.url, fragment } } });
    const go = (fragment: RegExp, url: string) => renderMail(rule(fragment), "en", { name: "Ada", message: "Hi", url });
    expect(() => go(/.*/, `${page("en")}"onclick=x`)).toThrow("url");
    const sticky = /id=\d+/y;
    for (let i = 0; i < 3; i += 1) expect(go(sticky, page("en")).text).toContain(page("en"));
  });

  it("a value that looks like a variable or a replacement pattern is not expanded", () => {
    const mail = render({ name: "{message}$&$1", message: "secret" });
    expect(mail.subject).toBe("Note from {message}$&$1");
  });
});

describe("refused, never an empty place or a foreign link", () => {
  it.each(["", "  ", "\u200b\u2060", "\r\n", "\u202e", "\u2800"])("an empty looking value %j", (name) => {
    expect(() => render({ name })).toThrow(MailTemplateError);
  });

  it.each([undefined, null, 7, {}, ["x"]])("the non-string %j", (name) => {
    const values = { name: name as unknown as string, message: "Hi", url: page("en") };
    expect(() => renderMail(sample(), "en", values)).toThrow("mail template refused: name");
  });

  it.each([
    page("ar"), "https://yulalab.com/contact#id=7", "http://yulalab.com/en/contact#id=7", "https://yulalab.com.evil.example/en/contact#id=7",
    "https://yulalab.com/en/contact", `${page("en")}x`, `${mailPageUrl("en", "/contact")}#token=7`, `${page("en")}"onclick=x`, `${page("en")}\r\nX: y`, `${page("en")}&next=//evil`, "javascript:alert(1)//",
    " https://yulalab.com/en/contact#id=7", "https://yulalab.com/en/contact/../../evil#id=7",
  ])("the link %j", (url) => {
    expect(() => render({ url })).toThrow("mail template refused: url");
  });

  it("a language without texts, and names every object has", () => {
    for (const locale of ["de", "TR", "", "constructor", "__proto__", undefined]) {
      expect(() => renderDataRequestVerification(locale as ProcessLocale, dataRequestVerificationUrl(TOKEN, "tr"))).toThrow("language");
    }
  });

  it.each<[string, Partial<MailTexts>]>([
    ["subject", { subject: " " }], ["subject", { subject: "a\nb {name}" }], ["heading", { heading: "Hello {nom}" }],
    ["paragraph", { paragraphs: ["{name}: {message} {"] }], ["action", { action: "x".repeat(MAIL_TEXT_LIMITS.action + 1) }],
    ["definition", { paragraphs: [] }], ["unused variable", { paragraphs: ["Someone wrote."] }],
    ["paragraph", { paragraphs: ["{message} {url}"] }],
  ])("a faulty translation: %s", (place, over) => {
    expect(() => renderMail(sample(over), "en", { name: "Ada", message: "Hi", url: page("en") })).toThrow(place);
  });

  it("is a type error first", () => {
    // @ts-expect-error a missing variable
    expect(() => renderMail(sample(), "en", { name: "Ada", url: page("en") })).toThrow("message");
    // @ts-expect-error a missing language
    const missing: MailDefinition<typeof variables, ProcessLocale> = { variables, action: "url", texts: { en: texts() } };
    // @ts-expect-error the button must open a link variable
    const wrong: MailDefinition<typeof variables, "en"> = { variables, action: "name", texts: { en: texts() } };
    expect(() => renderMail(missing, "tr", { name: "A", message: "B", url: page("en") })).toThrow("language");
    expect(() => renderMail(wrong, "en", { name: "A", message: "B", url: page("en") })).toThrow("definition");
  });
});

describe("right to left (YL-068)", () => {
  it("Arabic comes out right to left, with the address left to right", () => {
    const mail = render({ name: "Ada" }, "ar");
    expect(mail.html).toContain('<html lang="ar" dir="rtl">');
    expect(mail.html).toContain('<div lang="ar" dir="rtl" style='); // For clients that drop <html>.
    expect(mail.html).toContain(`<p dir="ltr" style="font-size:13px"><a href="${page("ar")}"`);
    expect(mail.subject).toBe("Note from \u2068Ada\u2069");
    expect(mail.html).toContain("overflow-wrap:anywhere");
  });
});

describe("the catalogue", () => {
  const inventory = JSON.parse(readFileSync(path.resolve(import.meta.dirname, "../docs/operations/process-mail-texts.json"), "utf8")) as {
    texts: ({ key: string; purpose: string; maxLength: number; placeholders: string[] } & Record<PersonMailLocale, string>)[];
  };
  const rows = Object.entries(PROCESS_MAILS).flatMap(([mail, { texts: byLocale }]) => {
    const list = (locale: PersonMailLocale): [string, number, string][] => {
      const own: MailTexts = byLocale[locale];
      return [
        [`${mail}.subject`, MAIL_TEXT_LIMITS.subject, own.subject], [`${mail}.heading`, MAIL_TEXT_LIMITS.heading, own.heading],
        ...own.paragraphs.map((text, i): [string, number, string] => [`${mail}.paragraphs.${i}`, MAIL_TEXT_LIMITS.paragraph, text]),
        [`${mail}.action`, MAIL_TEXT_LIMITS.action, own.action],
      ];
    };
    return PERSON_MAIL_LOCALES.map((locale) => ({ locale, list: list(locale) }));
  });

  it("every language has every text, with the same places", () => {
    expect(new Set(rows.map((row) => row.locale))).toEqual(new Set(PERSON_MAIL_LOCALES));
    for (const { list } of rows) {
      expect(list.map(([key]) => key)).toEqual(rows[0].list.map(([key]) => key));
      for (const [, max, text] of list) {
        expect(text.trim()).not.toBe("");
        expect([...text].length).toBeLessThanOrEqual(max);
      }
    }
    for (const locale of PERSON_MAIL_LOCALES) {
      expect(renderDataRequestVerification("en", dataRequestVerificationUrl(TOKEN, "en"), locale).locale).toBe(locale);
    }
  });

  it("the translator's file is the same as the code", () => {
    for (const locale of PERSON_MAIL_LOCALES) {
      expect(inventory.texts.map((row) => [row.key, row.maxLength, row[locale]])).toEqual(rows.filter((row) => row.locale === locale).flatMap((row) => row.list));
    }
    for (const row of inventory.texts) {
      expect(row.purpose).not.toBe("");
      for (const locale of PERSON_MAIL_LOCALES) {
        expect([...row.placeholders].sort()).toEqual([...row[locale].matchAll(/\{(\w+)\}/g)].map(([, name]) => name).sort());
      }
    }
  });

  it.each(PERSON_MAIL_LOCALES)("%s uses the published sentences of the page the link opens", (locale) => {
    const copy = VERIFICATION_COPY[locale];
    const { paragraphs, ...rest } = PROCESS_MAILS.data_request_verification.texts[locale];
    expect(rest).toEqual({ subject: copy.title, heading: copy.heading, action: copy.button });
    expect(paragraphs).toHaveLength(4); // The other three exist only in the mail: process-mails-languages.test.ts.
    expect(paragraphs[1]).toBe(copy.intro);
  });
});

/** Written out by hand: a changed word, place or link is seen. */
const GOLDEN: Record<"tr" | "en", { subject: string; text: string }> = {
  tr: {
    subject: "Veri talebinizi doğrulayın · Yula Lab",
    text: `Veri talebinizi doğrulayın\n\nBu e-postadaki bağlantı yalnızca bir sayfa açar. Doğrulamayı tamamlamak için o sayfadaki “Talebi doğrula” düğmesine basın.\n\nBu işlem, talepteki e-posta adresinin size ait olduğunu doğrular.\n\nBağlantı 24 saat geçerlidir.\n\nBu talebi siz yapmadıysanız bu e-postayı yok sayabilirsiniz.\n\nTalebi doğrula\nhttps://yulalab.com/tr/data-request/verify#token=${TOKEN}\n\nYula Lab\n`,
  },
  en: {
    subject: "Verify data request · Yula Lab",
    text: `Verify your data request\n\nThe link in this email only opens a page. To finish, press “Verify request” on that page.\n\nThis action confirms that the email address on the request belongs to you.\n\nThe link is valid for 24 hours.\n\nIf you did not make this request, you can ignore this email.\n\nVerify request\nhttps://yulalab.com/en/data-request/verify#token=${TOKEN}\n\nYula Lab\n`,
  },
};

describe.each(["tr", "en"] as const)("the verification mail in %s, as the provider gets it", (locale) => {
  const verificationUrl = dataRequestVerificationUrl(TOKEN, locale);
  const message: MailMessage = {
    outboxId: "11111111-1111-4111-8111-111111111111", eventType: "data_request_verification", to: "ada@example.com", locale,
    displayLocale: null, data: { requestType: "delete", verificationUrl },
  };
  const send = async (over: Partial<MailMessage> = {}) => {
    const fetchImpl = vi.fn(async (_url: unknown, _init?: RequestInit) => new Response("", { status: 202 }));
    await sendgridTransport("SG.key", APPROVED_MAIL_IDENTITY, fetchImpl as unknown as typeof fetch).send({ ...message, ...over });
    return JSON.parse(String(fetchImpl.mock.calls[0][1]?.body));
  };
  const envelope = {
    from: { email: "yula@yulalab.com", name: "Yula Lab" }, reply_to: { email: "yula@yulalab.com" },
    tracking_settings: { click_tracking: { enable: false, enable_text: false }, open_tracking: { enable: false } },
  };
  const to = { to: [{ email: "ada@example.com" }], custom_args: { yulalab_outbox_id: message.outboxId } };
  const templateId = FAKE_TEMPLATE_IDS[`SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_${locale === "tr" ? "TR" : "EN"}`];

  beforeEach(() => {
    for (const [key, value] of Object.entries(FAKE_TEMPLATE_IDS)) vi.stubEnv(key, value);
    vi.stubEnv("MAIL_SITE_TEXT_ENABLED", undefined);
  });
  afterEach(() => vi.unstubAllEnvs());

  it.each([undefined, "", "0", "true", " 1"])("switch %j: the whole request is the one from before", async (value) => {
    vi.stubEnv("MAIL_SITE_TEXT_ENABLED", value);
    expect(await send()).toEqual({
      personalizations: [{ ...to, dynamic_template_data: { requestType: "delete", verificationUrl } }], ...envelope, template_id: templateId,
    });
  });

  it("switch on: our own text, plain part first, and no provider template", async () => {
    vi.stubEnv("MAIL_SITE_TEXT_ENABLED", "1");
    const { content, ...rest } = await send();
    expect(rest).toEqual({ personalizations: [to], ...envelope, subject: GOLDEN[locale].subject });
    expect(content.map((part: { type: string }) => part.type)).toEqual(["text/plain", "text/html"]);
    expect(content[0].value).toBe(GOLDEN[locale].text);
    expect(content[1].value).toContain(`<html lang="${locale}" dir="ltr">`);
    expect(content[1].value.split(`href="${verificationUrl}"`)).toHaveLength(3);
  });

  it.each(["", "1"])("switch %j: a wrong language or link is refused before the network", async (value) => {
    vi.stubEnv("MAIL_SITE_TEXT_ENABLED", value);
    const other = dataRequestVerificationUrl(TOKEN, locale === "tr" ? "en" : "tr");
    for (const over of [{ locale: "de" as ProcessLocale }, { data: { ...message.data, verificationUrl: other } }]) {
      const error = await send(over).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(MailProviderRejectionError);
      expect(error).toMatchObject({ status: 400, ambiguous: false });
      expect(String(error)).not.toContain(TOKEN);
    }
  });

  it("the link names its language, and the site keeps it for the page", () => {
    const response = middleware(new NextRequest(verificationUrl.split("#")[0], { headers: { cookie: "NEXT_LOCALE=de" } }));
    expect(response.status).toBe(locale === "tr" ? 307 : 209);
    if (locale !== "tr") return;
    expect(response.headers.get("location")).toBe("https://yulalab.com/data-request/verify"); // The browser keeps the fragment.
    expect(response.headers.get("set-cookie")).toContain("NEXT_LOCALE=tr");
  });
});
