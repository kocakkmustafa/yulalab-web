import { readFileSync } from "node:fs";
import path from "node:path";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import legal from "@/data/legal-text.json";
import { PRIVACY_NOTICE, type NoticeParagraph } from "@/data/privacy-notice";
import { SUPPORTED_LOCALES, type Locale } from "@/i18n/locales";
import { nextTextsOn, nextTextsReset } from "./helpers/next-texts-on";

vi.mock("next-intl/server", () => ({ setRequestLocale: vi.fn() }));
vi.mock("@/i18n/navigation", () => ({ Link: "a" }));
const redirect = vi.hoisted(() => vi.fn((to: string) => { throw new Error(`redirect ${to}`); }));
vi.mock("next/navigation", async (original) => ({ ...(await original<object>()), redirect }));
afterEach(() => {
  vi.unstubAllEnvs();
  nextTextsReset();
});
const escaped = (value: string) => renderToStaticMarkup(<>{value}</>);

/** WEBSITE-M08: the corrected words of the next legal texts, and of the forms. Each stands behind a switch. */
const FORM: Record<Locale, string> = {
  tr: "Sitede bir iletişim formu var ve gönderdiğiniz bilgiler aşağıda anlatılan kayda girer.",
  en: "The site has a contact form, and what you send through it enters the record described below.",
  "es-419": "El sitio tiene un formulario de contacto y lo que envías entra en el registro descrito abajo.",
  "pt-BR": "O site tem um formulário de contato, e o que você envia entra no registro descrito abaixo.",
  de: "Die Website enthält ein Kontaktformular. Ihre darüber gesendeten Angaben fließen in die unten beschriebene Aufzeichnung ein.",
  fr: "Le site propose un formulaire de contact ; ce que vous y envoyez entre dans le registre décrit ci-dessous.",
  ja: "サイトにはお問い合わせフォームがあり、そこから送った内容は以下に説明する記録に入ります。",
  ar: "يوجد في الموقع نموذج تواصل، وتدخل البيانات التي ترسلها من خلاله في السجل الموضح أدناه.",
  it: "Sul sito è presente un modulo di contatto e ciò che invii entra nel registro descritto sotto.",
  ko: "사이트에 문의 양식이 있으며 제출한 내용은 아래 기록에 들어갑니다.",
  id: "Situs ini menyediakan formulir kontak, dan isinya masuk ke catatan yang dijelaskan di bawah.",
  pl: "W witrynie jest formularz kontaktowy, a przesłane dane trafiają do opisanego poniżej rejestru.",
  hi: "साइट पर संपर्क फ़ॉर्म है और उससे भेजी जानकारी नीचे बताए रिकॉर्ड में जाती है।",
  "zh-Hans": "网站设有联系表单，通过它发送的信息会进入下方说明的记录。",
};
/** Language, words that went, words that came. Every variant of the paragraph has them. */
const RECORDING: [Locale, string, string][] = [
  ["id", "saat Anda membuka pelajaran berikutnya", "berkas itu dihapus saat Anda membuka pelajaran lagi pada kesempatan berikutnya."],
  ["pl", "własne zapisy", "Czytanie, ćwiczenie i samodzielnie zgłaszane postępy w kursie nie są oceną umiejętności z kamery."],
  ["pl", "Brak SDK", "Aplikacje nie zawierają SDK reklamowych ani śledzących zachowanie."],
  ["zh-Hans", "、以及", "以及您离开该课时时删除"],
  ["zh-Hans", "课时的时候", "它会在您下次打开课时时删除"],
  ["ko", "직접 진행 기록", "직접 기록한 진행 상황"],
];
const CATALOGUE = [
  ["it", "accountDeletion", "aprendolo e confermando", "Finché il link è valido, se lo apri e confermi, la richiesta conta come verificata."],
  ["zh-Hans", "studio", "提供实际工作", "YULA 负责动手做事，不提供资金"],
  ["ja", "studio", "その状態を表示", "期限を過ぎた主張は期限切れと表示します。"],
] as const;
const messages = (locale: string) => JSON.parse(readFileSync(path.resolve(import.meta.dirname, `../messages/${locale}.json`), "utf8"));
const recording = legal.paragraphs["motion.recording"];

describe("the corrected words", () => {
  it.each(SUPPORTED_LOCALES)("%s: the form stands on the site, not on the pages of two languages", (locale) => {
    const first: NoticeParagraph = PRIVACY_NOTICE!.sections[0].paragraphs[0];
    expect(first.when).toBe("formOpen");
    expect(first.text[locale].startsWith(FORM[locale])).toBe(true);
    expect(first.text[locale].length).toBeGreaterThan(FORM[locale].length);
  });

  it.each(RECORDING)("%s: %s", (locale, old, now) => {
    for (const { text } of recording) {
      expect(text[locale]).not.toContain(old);
      expect(text[locale]).toContain(now);
    }
  });

  it.each(CATALOGUE)("%s, %s: %s", (locale, part, old, now) => {
    const text = JSON.stringify(messages(locale));
    expect(text).not.toContain(old);
    expect(JSON.stringify(messages(locale)[part])).toContain(now);
  });
});

describe("with its switch off nobody sees them, with it on they are shown", () => {
  async function render(page: "privacy" | "motion", locale: Locale) {
    const { default: Page } = (await (page === "privacy" ? import("@/app/[locale]/privacy/page") : import("@/app/[locale]/privacy/motion/page"))) as {
      default: (props: { params: Promise<{ locale: string }> }) => Promise<ReactElement>;
    };
    return renderToStaticMarkup(<NextIntlClientProvider locale={locale} messages={{}}>{await Page({ params: Promise.resolve({ locale }) })}</NextIntlClientProvider>);
  }
  const recordingWords = (locale: Locale) => RECORDING.filter(([language]) => language === locale).map(([, , now]) => escaped(now));

  it("the privacy pages, next texts off", async () => {
    nextTextsOn();
    // The state is set here and not read from the site, so this holds also after the day of the next texts.
    vi.doMock("@/data/privacy-notice-switch", () => ({ PRIVACY_NOTICE_LIVE: false, NEXT_NOTICE_VERSION: null }));
    vi.stubEnv("LEADS_ENABLED", "0");
    for (const locale of SUPPORTED_LOCALES) {
      expect(await render("privacy", locale), locale).not.toContain(escaped(FORM[locale]));
      const motion = await render("motion", locale);
      for (const now of recordingWords(locale)) expect(motion, locale).not.toContain(now);
    }
  }, 60_000);

  it("the privacy pages, next texts on: the form sentence only while the form is open", async () => {
    nextTextsOn();
    for (const locale of SUPPORTED_LOCALES) {
      vi.stubEnv("LEADS_ENABLED", "1");
      expect(await render("privacy", locale), locale).toContain(escaped(FORM[locale]));
      vi.stubEnv("LEADS_ENABLED", "0");
      expect(await render("privacy", locale), locale).not.toContain(escaped(FORM[locale]));
      const motion = await render("motion", locale);
      for (const now of recordingWords(locale)) expect(motion, locale).toContain(now);
    }
  }, 60_000);

  it.each([["ja", CATALOGUE[2][3]], ["zh-Hans", CATALOGUE[1][3]]])("the studio page, %s: closed it sends its reader to the contact page, open it shows the words", async (locale, now) => {
    const { default: Studio } = await import("@/app/[locale]/studio/page");
    const page = () => Studio({ params: Promise.resolve({ locale }) });
    vi.stubEnv("STUDIO_ENABLED", "false");
    await expect(page()).rejects.toThrow(`redirect /${locale}/contact`);
    vi.stubEnv("STUDIO_ENABLED", "true");
    expect(renderToStaticMarkup(<NextIntlClientProvider locale={locale} messages={messages(locale)}>{await page()}</NextIntlClientProvider>)).toContain(now);
  });
});
