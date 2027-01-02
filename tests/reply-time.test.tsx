import "./helpers/texts-before";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { SUPPORTED_LOCALES, type Locale } from "@/i18n/locales";
import { isProcessLocale } from "@/i18n/process-locale";
import { REPLY_TIME_LIVE } from "@/data/reply-time-switch";

/** The reply-time sentence and the shorter language notice: nothing of them while the switch is off, both when it is on. */
const root = path.resolve(import.meta.dirname, "..");
const read = (file: string) => JSON.parse(readFileSync(path.join(root, `messages/${file}.json`), "utf8"));
const MESSAGES = Object.fromEntries(SUPPORTED_LOCALES.map((locale) => [locale, read(locale)]));
const controls = vi.hoisted(() => ({ live: false }));

vi.mock("@/data/reply-time-switch", async (original) => {
  const real = await original<{ REPLY_TIME_LIVE: boolean }>();
  return { get REPLY_TIME_LIVE() { return controls.live || real.REPLY_TIME_LIVE; } };
});
vi.mock("next-intl/server", async () => {
  const { createTranslator } = await import("next-intl");
  return {
    setRequestLocale: vi.fn(),
    getTranslations: async ({ locale, namespace }: { locale: string; namespace: string }) => createTranslator({ locale, namespace, messages: MESSAGES[locale] }),
  };
});
vi.mock("@/i18n/navigation", () => ({ Link: "a" }));

/** Turkish word for word; the other languages follow it. */
const SENTENCE: Record<Locale, string> = {
  tr: "3 iş günü içinde cevap veririz.",
  en: "We reply within 3 business days.",
  ...(Object.fromEntries(SUPPORTED_LOCALES.filter((l) => l !== "tr" && l !== "en")
    .map((l) => [l, read(`content-${l}`)["We reply within 3 business days."]])) as Record<Exclude<Locale, "tr" | "en">, string>),
};

type PageModule = { default: (props: { params: Promise<{ locale: string }> }) => Promise<ReactElement> };
async function render(load: () => Promise<unknown>, locale: Locale) {
  const page = (await load()) as PageModule;
  const element = await page.default({ params: Promise.resolve({ locale }) });
  return renderToStaticMarkup(<NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>{element}</NextIntlClientProvider>);
}
const escaped = (value: string) => renderToStaticMarkup(<>{value}</>);
const support = () => import("@/app/[locale]/support/page");
const contact = () => import("@/app/[locale]/contact/page");
const studio = () => import("@/app/[locale]/studio/page");

afterEach(() => {
  controls.live = false;
  vi.unstubAllEnvs();
});

it("is off", async () => {
  const real = await vi.importActual<{ REPLY_TIME_LIVE: boolean }>("@/data/reply-time-switch");
  expect(real.REPLY_TIME_LIVE).toBe(false);
  expect(REPLY_TIME_LIVE).toBe(false);
});

describe.each(SUPPORTED_LOCALES)("%s", (locale) => {
  const messages = MESSAGES[locale];

  it("support page: today's target while off, the reply time instead of it when on", async () => {
    const off = await render(support, locale);
    expect(off).not.toContain(escaped(SENTENCE[locale]));
    controls.live = true;
    const on = await render(support, locale);
    expect(SENTENCE[locale], "a sentence of its own").toMatch(/3/);
    if (locale !== "en") expect(SENTENCE[locale]).not.toBe(SENTENCE.en);
    const paragraph = (html: string) => /<p[^>]*data-testid="support-response-target"[^>]*>(.*?)<\/p>/.exec(html)![1];
    expect(paragraph(on)).toContain(escaped(SENTENCE[locale]));
    expect(paragraph(on)).toContain('data-testid="support-response-privacy"');
    // Off and on differ in that paragraph only.
    expect(on.replace(paragraph(on), "")).toBe(off.replace(paragraph(off), ""));
  });

  it("the shorter notice is the present one without its last clause", () => {
    for (const { intakeLanguageNotice: full, intakeLanguageNoticeReplyTime: short } of [messages.contact, messages.studio.form]) {
      expect(short.length).toBeLessThan(full.length);
      expect(full.startsWith(short.slice(0, -1))).toBe(true);
    }
  });

  it("contact and studio: unchanged while off, the shorter notice when on", async () => {
    vi.stubEnv("LEADS_ENABLED", "");
    vi.stubEnv("STUDIO_ENABLED", "true");
    for (const [load, words] of [[contact, messages.contact], [studio, messages.studio.form]] as const) {
      controls.live = false;
      const off = await render(load, locale);
      controls.live = true;
      const on = await render(load, locale);
      if (isProcessLocale(locale)) {
        expect(off + on).not.toContain("data-intake-language-notice");
        expect(on).toBe(off);
        continue;
      }
      expect(off).toContain(escaped(words.intakeLanguageNotice));
      expect(on).not.toContain(escaped(words.intakeLanguageNotice));
      expect(on).toContain(escaped(words.intakeLanguageNoticeReplyTime));
    }
  });
});
