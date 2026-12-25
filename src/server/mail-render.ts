import { isLocale, type Locale } from "@/i18n/locales";

/**
 * The one template of every mail to a person outside (YL-067 a).
 *
 * A mail is a definition (typed variables, one text set per language) and
 * comes out as subject, plain text and HTML in ONE language. Anything missing
 * or odd is a refusal (MailTemplateError), never an empty place, a second
 * language or a raw value. docs/operations/process-mails.md
 */

/** `text`: one line, cut at `max` visible characters. `link`: exactly our own page in the language of the mail. */
export type MailVariable =
  | Readonly<{ kind: "text"; max: number }>
  | Readonly<{ kind: "link"; page: `/${string}`; fragment: RegExp }>;
export type MailVariables = Readonly<Record<string, MailVariable>>;

/** Plain sentences. `{name}` stands for a text variable; no HTML, no line break. */
export type MailTexts = Readonly<{
  subject: string;
  heading: string;
  paragraphs: readonly string[];
  action: string;
}>;

export type MailDefinition<V extends MailVariables, L extends Locale> = Readonly<{
  variables: V;
  /** The link variable the button opens. */
  action: { [K in keyof V]: V[K] extends { kind: "link" } ? K : never }[keyof V] & string;
  /** Every language of the contract: a missing one does not compile. */
  texts: Readonly<Record<L, MailTexts>>;
}>;

export type MailValues<V extends MailVariables> = Readonly<Record<keyof V, string>>;
export type RenderedMail = Readonly<{ locale: Locale; subject: string; text: string; html: string }>;

/** Longest text a translator may write, in characters, with `{name}` counted as written. */
export const MAIL_TEXT_LIMITS = Object.freeze({ subject: 70, heading: 70, paragraph: 300, action: 40 });

/** Names the place, never the value: the message can reach a log. */
export class MailTemplateError extends Error {
  constructor(place: string) {
    super(`mail template refused: ${place}`);
    this.name = "MailTemplateError";
  }
}

const SITE = "https://yulalab.com";
const BRAND = "Yula Lab";
const PLACEHOLDER = /\{([A-Za-z]+)\}/g;
const LINE_BREAK_OR_CONTROL = /[\p{Cc}\p{Zl}\p{Zp}]/u;
const RTL_LETTER = /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u;

/**
 * Address of one of our pages with the language ALWAYS named, English too:
 * `/en/...` leads to the plain address in one step (src/middleware.ts), a
 * browser keeps what stands behind `#`, and a mail that waits in the queue
 * during a release has the same address before and after it.
 */
export function mailPageUrl(locale: Locale, page: `/${string}`): string {
  return `${SITE}/${locale}${page}`;
}

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

/** One visible line without direction overrides, cut between visible characters (never inside an emoji). */
function cleanText(name: string, value: unknown, max: number, locale: Locale): string {
  if (typeof value !== "string") throw new MailTemplateError(name);
  const line = value.toWellFormed()
    .replace(/\p{Bidi_Control}/gu, "")
    .replace(/[\p{Cc}\p{Z}]+/gu, " ")
    .trim();
  if (!line.replace(/[\p{Default_Ignorable_Code_Point}\s\u2800]/gu, "")) throw new MailTemplateError(name);
  // Bounded before the split: one visible character can carry thousands of marks.
  const bounded = line.slice(0, max * 16).toWellFormed();
  const characters = Array.from(new Intl.Segmenter(locale, { granularity: "grapheme" }).segment(bounded), (s) => s.segment);
  if (bounded.length === line.length && characters.length <= max) return line;
  return `${characters.slice(0, max - 1).join("").trimEnd()}…`;
}

function checkLink(name: string, value: unknown, rule: { page: `/${string}`; fragment: RegExp }, locale: Locale): string {
  const prefix = `${mailPageUrl(locale, rule.page)}#`;
  if (typeof value !== "string" || !value.startsWith(prefix)) throw new MailTemplateError(name);
  const fragment = value.slice(prefix.length);
  // The rule must cover the whole rest, whatever its own anchors and flags are.
  if (/[^\w=.~-]/.test(fragment) || !new RegExp(`^(?:${rule.fragment.source})$`).test(fragment)) throw new MailTemplateError(name);
  return value;
}

/** The text itself is checked too: a translation can lose a variable, bring a brace or be empty. */
function checkSentence(key: string, sentence: unknown, limit: number, known: ReadonlySet<string>, used: Set<string>): void {
  if (typeof sentence !== "string" || !sentence.trim() || [...sentence].length > limit
    || LINE_BREAK_OR_CONTROL.test(sentence) || /\p{Bidi_Control}/u.test(sentence)
    || /[{}]/.test(sentence.replace(PLACEHOLDER, ""))) throw new MailTemplateError(key);
  for (const [, name] of sentence.matchAll(PLACEHOLDER)) {
    if (!known.has(name)) throw new MailTemplateError(key);
    used.add(name);
  }
}

export function renderMail<V extends MailVariables, L extends Locale>(
  definition: MailDefinition<V, L>,
  locale: L,
  values: MailValues<V>,
): RenderedMail {
  if (!isLocale(locale) || !Object.hasOwn(definition.texts, locale)) throw new MailTemplateError("language");
  const texts = definition.texts[locale];

  const given = new Map<string, string>();
  const links = new Map<string, string>();
  for (const [name, rule] of Object.entries(definition.variables)) {
    const value: unknown = Object.hasOwn(values, name) ? values[name] : undefined;
    if (rule.kind === "text") given.set(name, cleanText(name, value, rule.max, locale));
    else links.set(name, checkLink(name, value, rule, locale));
  }
  const url = links.get(definition.action);
  if (!url || !Array.isArray(texts.paragraphs) || texts.paragraphs.length === 0) throw new MailTemplateError("definition");

  const known = new Set(given.keys());
  const used = new Set<string>();
  checkSentence("subject", texts.subject, MAIL_TEXT_LIMITS.subject, known, used);
  checkSentence("heading", texts.heading, MAIL_TEXT_LIMITS.heading, known, used);
  for (const paragraph of texts.paragraphs) checkSentence("paragraph", paragraph, MAIL_TEXT_LIMITS.paragraph, known, used);
  checkSentence("action", texts.action, MAIL_TEXT_LIMITS.action, known, used);
  if (used.size !== known.size) throw new MailTemplateError("unused variable");

  const rtl = locale === "ar";
  // One pass with a function: a value that looks like `{name}` or `$&` stays a value.
  const plain = (sentence: string) => sentence.replace(PLACEHOLDER, (_match, name: string) => {
    const value = given.get(name)!;
    return rtl || RTL_LETTER.test(value) ? `\u2068${value}\u2069` : value;
  });
  const html = (sentence: string) => escapeHtml(sentence)
    .replace(PLACEHOLDER, (_match, name: string) => `<bdi>${escapeHtml(given.get(name)!)}</bdi>`);

  const subject = plain(texts.subject);
  const language = `lang="${locale}" dir="${rtl ? "rtl" : "ltr"}"`;
  const href = escapeHtml(url);
  return Object.freeze({
    locale,
    subject,
    text: [plain(texts.heading), ...texts.paragraphs.map(plain), `${plain(texts.action)}\n${url}`, BRAND].join("\n\n") + "\n",
    html: [
      `<!doctype html><html ${language}><head><meta charset="utf-8">`,
      `<meta name="viewport" content="width=device-width"><title>${escapeHtml(subject)}</title></head>`,
      '<body style="margin:0;padding:24px;background:#ffffff">',
      // Language, direction and wrapping again here: some mail clients drop <html> and <body>.
      `<div ${language} style="max-width:560px;margin:0 auto;color:#17141e;font-family:system-ui,sans-serif;line-height:1.6;overflow-wrap:anywhere;word-break:${locale === "ko" ? "keep-all" : "break-word"}">`,
      `<h1 style="font-size:24px;line-height:1.4">${html(texts.heading)}</h1>`,
      ...texts.paragraphs.map((paragraph) => `<p>${html(paragraph)}</p>`),
      `<p><a href="${href}" style="display:inline-block;padding:12px 24px;border-radius:24px;background:#17141e;color:#ffffff">${html(texts.action)}</a></p>`,
      `<p dir="ltr" style="font-size:13px"><a href="${href}" style="color:#4f3181">${href}</a></p>`,
      `<p>${BRAND}</p></div></body></html>`,
    ].join("\n"),
  });
}
