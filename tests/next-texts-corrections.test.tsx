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

const messages = (locale: string) => JSON.parse(readFileSync(path.resolve(import.meta.dirname, `../messages/${locale}.json`), "utf8"));
/** Every text of one language in a file of the next texts. */
const textsOf = (value: unknown, locale: Locale): string[] =>
  typeof value !== "object" || value === null ? []
    : "tr" in value && "en" in value ? [(value as unknown as Record<Locale, string>)[locale]]
      : Object.values(value).flatMap((inner) => textsOf(inner, locale));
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
/** What the consent page gets back from its service (`src/lib/private-pages/consent.ts`): Turkish and English word for word. */
const CONSENT = {
  tr: "Hizmet IP adresinizi ve tarayıcı bilgilerinizi de görür ve gencin maskelenmiş e-posta adresini, talebin durumunu ve bitiş zamanını, karar verildiyse kararın gününü ve cihaz için verilip verilmediğini sayfaya gönderir.",
  en: "The service also sees your IP address and browser details and returns to the page the teen's masked email address, the state of the request and when it ends and, if a decision was made, its day and whether it was made for a device.",
};
const DEVICE: Record<Locale, string> = { tr: "cihaz", en: "device", "es-419": "dispositivo", "pt-BR": "dispositivo", de: "Gerät", fr: "appareil", ja: "端末", ar: "لجهاز", it: "dispositivo", ko: "기기", id: "perangkat", pl: "urządzenia", hi: "डिवाइस", "zh-Hans": "设备" };
/** Small corrections: language, words that went, words that came (`null`: nothing in their place). `legal` and `notice` are the two files of the next texts. */
const SMALL: [Locale, "legal" | "notice", string, string | null][] = [
  ["ja", "notice", "データのご依頼", messages("ja").leadForm.intents.privacy],
  ["tr", "notice", "tarayıcı site verilerini temizleyerek", "tarayıcınızdaki site verilerini temizleyerek bu tercihi silebilirsiniz."],
  ["tr", "notice", "mağazaya kaç kez", "Hangi sayfa ve düğmelerin insanları bir ürüne ya da mağazaya götürdüğünü sayarız."],
  ["hi", "notice", "देर से देर", "यह अधिक से अधिक टैब बंद होने तक रहता है, फिर हट जाता है।"],
  ["pl", "legal", "nie osiągnąłeś wieku", "Jeśli nie osiągnąłeś lub nie osiągnęłaś wieku zgody cyfrowej"],
  ["hi", "notice", "और, अगर आपको यहाँ", "और, अगर वे आपको यहाँ लाने वाले लिंक में थे, तो yula.utm"],
  ["zh-Hans", "legal", "30天", "最迟在 30 天内"],
  ["es-419", "legal", "Türkiye", "Turquía"],
  ["pt-BR", "legal", "Türkiye", "Turquia"],
  ["fr", "legal", "Türkiye", "Turquie"],
  ["it", "legal", "Türkiye", "Turchia"],
  ["pt-BR", "legal", "agente de usuário", "agente do usuário"],
  ["id", "legal", "browser", "peramban"],
  ["ja", "legal", "、米国", null],
  ["ja", "legal", "（米国）", "（アメリカ合衆国）"],
];
const CATALOGUE = [
  ["it", "accountDeletion", "aprendolo e confermando", "Finché il link è valido, se lo apri e confermi, la richiesta conta come verificata."],
  ["zh-Hans", "studio", "提供实际工作", "YULA 负责动手做事，不提供资金"],
  ["ja", "studio", "その状態を表示", "期限を過ぎた主張は期限切れと表示します。"],
] as const;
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

  it("the consent page: all that its service returns is told", () => {
    const paragraph = PRIVACY_NOTICE!.sections.flatMap(({ paragraphs }) => paragraphs).find(({ text }) => text.en.includes("{consentService}"))!;
    expect(paragraph.text.tr).toContain(CONSENT.tr);
    expect(paragraph.text.en).toContain(CONSENT.en);
    for (const locale of SUPPORTED_LOCALES) expect(paragraph.text[locale], locale).toContain(DEVICE[locale]);
  });

  it.each(SMALL)("%s, %s: %s", (locale, file, old, now) => {
    const text = textsOf(file === "legal" ? legal : PRIVACY_NOTICE, locale).join("\n");
    expect(text).not.toContain(old);
    if (now !== null) expect(text).toContain(now);
  });

  it("zh-Hans: the notes use the full-width marks", () => {
    for (const note of textsOf(legal.notes, "zh-Hans")) expect(note).not.toMatch(/[\u4e00-\u9fff][,:;]|[,:;][\u4e00-\u9fff]/);
  });

  it("the change note on the deletion page is the short one, and the long one stays on the privacy page", () => {
    const at = (doc: string) => legal.notes.filter(({ docs, step }) => step === "approvalRecords" && docs.includes(doc)).map(({ text }) => text);
    expect(at("delete-motion").map(({ tr, en }) => [tr, en])).toEqual([["Bazı kayıtların ne zaman silindiğini ekledik.", "We added when some records are deleted."]]);
    expect(at("privacy-motion").map(({ tr }) => tr)).toEqual(["Veli e-posta adresinin özetinin ne zaman kaldırıldığı ve istek sayaçları ile kullanım günü kayıtları açıklandı."]);
    expect(new Set(Object.values(at("delete-motion")[0])).size).toBe(SUPPORTED_LOCALES.length);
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
