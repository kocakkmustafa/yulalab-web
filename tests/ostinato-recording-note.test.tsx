import "./helpers/texts-before";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { SUPPORTED_LOCALES, type Locale } from "@/i18n/locales";
import { MOTION_STORE_NAMES, motionPublishedSentence } from "@/data/motion-store-names";
import { LEGAL_VERSIONS } from "@/data/legal-versions";
import { text } from "@/lib/localized";
import TermsPage from "@/app/[locale]/terms/page";
import SupportPage from "@/app/[locale]/support/page";
import MotionPrivacyPage from "@/app/[locale]/privacy/motion/page";
import MotionDeletePage from "@/app/[locale]/delete-account/motion/page";
import source from "@/data/legal-text.json";
import { nextTextsOn, nextTextsReset } from "./helpers/next-texts-on";
import en from "../messages/en.json";

vi.mock("next-intl/server", () => ({ setRequestLocale: vi.fn() }));
vi.mock("@/i18n/navigation", () => ({ Link: "a" }));

/**
 * WEB-237: three Ostinato leftovers of the OST-111 request (rows 4 and 7).
 *
 * 1. The product page note (`product.ostinato.note`, rendered by ProductPage) said the optional own recording is
 *    "deleted when the session ends". The app keeps the last practice run as a temporary WAV file and deletes it when
 *    the next run starts, when a run fails or is abandoned, and when the lesson is left; it is never uploaded. The
 *    Motion privacy page already says so and is the reference: the English and Turkish notes must share its wording.
 * 2. The support page names all five Motion apps; like the privacy and deletion pages it now says that only Ostinato is
 *    published today. The terms stay as published until the next ones have their day (YL-TERMS), so they say it only
 *    with `PRIVACY_NOTICE_LIVE` on. Both states are checked.
 *
 * Ostinato proof limits, round 2 (2026-12-17; source text: kocakkmustafa/ostinato `docs/support/FAQ.md` answer 8): the
 * note no longer states "processed on your device", "not uploaded" or "never uploaded" as the site's own fact. It quotes
 * the app ("the app's own text says ... is not uploaded"; the app's own-recording text says "It is not uploaded"),
 * because the network test does not cover native code or plugins and no on-device capture was done
 * (`docs/store/PRIVACY-DECLARATIONS-2.0.md:28`). The deletion wording still matches the privacy page. The privacy page
 * keeps its own "never uploaded" sentence until a new legal version can be dated, so "never" is pinned there only.
 */
const root = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");
const note = (locale: string) =>
  (JSON.parse(read(`messages/${locale}.json`)) as { product: { ostinato: { note: string } } }).product.ostinato.note;
const escaped = (value: string) => renderToStaticMarkup(<>{value}</>);
const count = (haystack: string, needle: string) => haystack.split(needle).length - 1;

/**
 * A short distinctive piece of the retired last sentence of each locale ("... deleted when the session ends"), copied
 * from the note as it stood at ddf843ed. Pinned as text instead of read from git at test time: CI checks out without
 * history, and "differs from the base" would also pass for a typo fix that keeps the wrong claim.
 */
const RETIRED: Record<Locale, string> = {
  tr: "oturum sonunda silinir",
  en: "when the session ends",
  "es-419": "al terminar la sesión",
  "pt-BR": "ao final da sessão",
  de: "am Ende der Sitzung",
  fr: "à la fin de la séance",
  ja: "セッション終了時",
  ar: "عند انتهاء الجلسة",
  it: "alla fine della sessione",
  ko: "세션이 끝나면",
  id: "saat sesi berakhir",
  pl: "po zakończeniu sesji",
  hi: "सत्र खत्म होने पर",
  "zh-Hans": "本次练习结束时",
};

describe("Ostinato product note: the optional own recording", () => {
  it.each(SUPPORTED_LOCALES)("%s names the temporary WAV file and no longer says it goes when the session ends", (locale) => {
    const value = note(locale);
    expect(value).toContain("WAV");
    expect(value).not.toContain(RETIRED[locale]);
    // No directional marks and no leftover placeholder.
    expect(value).not.toMatch(/[‎‏‪-‮⁦-⁩{}]/);
  });

  /**
   * The same pieces for the twelve other languages: the three deletion conditions and the privacy page's "never uploaded".
   * The three conditions must stand in the product note AND in the privacy translation of the recording paragraph (the
   * catalogue entry of the Motion privacy page), so a note that drops a condition turns red. The fourth piece ("never
   * uploaded") stays in the privacy translation and must NOT come back into the note as a flat claim. Fragments avoid
   * apostrophes, which the two texts write differently in French.
   */
  const OTHER: Record<Exclude<Locale, "en" | "tr">, readonly [string, string, string, string]> = {
    de: ["wenn Sie den nächsten Durchgang starten", "wenn ein Durchgang fehlschlägt oder abgebrochen wird", "wenn Sie die Lektion verlassen", "nie hochgeladen"],
    fr: ["lorsque vous lancez le passage suivant", "échoue ou est abandonné", "lorsque vous quittez la leçon", "jamais envoyé"],
    "es-419": ["cuando empiezas la siguiente tanda", "cuando una tanda falla o se abandona", "cuando sales de la lección", "nunca se sube"],
    "pt-BR": ["quando você inicia a próxima rodada", "quando uma rodada falha ou é abandonada", "quando você sai da aula", "nunca é enviado"],
    it: ["quando avvii il giro successivo", "quando un giro fallisce o viene abbandonato", "quando esci dalla lezione", "mai caricato"],
    pl: ["gdy zaczynasz kolejne podejście", "gdy podejście się nie powiedzie lub zostanie porzucone", "gdy opuszczasz lekcję", "nigdy nie jest wysyłany"],
    id: ["saat Anda memulai putaran berikutnya", "saat putaran gagal atau ditinggalkan", "saat Anda keluar dari pelajaran", "tidak pernah diunggah"],
    ja: ["次の練習を始めたとき", "練習が失敗または中断されたとき", "レッスンを離れたとき", "アップロードされることはありません"],
    ko: ["다음 회차를 시작할 때", "회차가 실패하거나 중단될 때", "레슨을 나갈 때", "절대 업로드되지 않습니다"],
    "zh-Hans": ["您开始下一次练习", "某次练习失败或被放弃", "您离开该课时的时候", "绝不会被上传"],
    ar: ["عند بدء الجولة التالية", "وعند فشل الجولة أو التخلي عنها", "وعند مغادرتك الدرس", "ولا يُرفع أبدًا"],
    hi: ["अगला दौर शुरू करने पर", "किसी दौर के विफल होने या अधूरा छोड़े जाने पर", "पाठ से बाहर निकलने पर", "कभी अपलोड नहीं होती"],
  };

  /** The agreed sentence on the recording, as the note holds it (Turkish decided; the other languages are its translations). */
  const AGREED: Record<Locale, string> = {
    tr: "Nota değerlendirildikten sonra durdurduğun turun kaydını dinleyebilirsin; yeni tur başlayınca ya da dersten çıkınca silinir.",
    en: "Once a note has been assessed, you can listen to the recording of a run you stop; it is deleted when a new run starts or when you leave the lesson.",
    "es-419": "Después de que se evalúa una nota, puedes escuchar la grabación de una tanda que detengas; se borra cuando empieza una nueva tanda o cuando sales de la lección.",
    "pt-BR": "Depois que uma nota é avaliada, você pode ouvir a gravação de uma rodada que interromper; ela é apagada quando começa uma nova rodada ou quando você sai da aula.",
    de: "Nach der Bewertung eines Tons können Sie die Aufnahme eines Durchgangs, den Sie stoppen, anhören; sie wird gelöscht, wenn ein neuer Durchgang beginnt oder Sie die Lektion verlassen.",
    fr: "Une fois une note évaluée, vous pouvez écouter l’enregistrement d’un passage que vous arrêtez ; il est supprimé au début d’un nouveau passage ou quand vous quittez la leçon.",
    ja: "音の評価が終わったあと、自分で停止した演奏の録音を聴けます。録音は、新しい演奏を始めたときやレッスンを離れたときに削除されます。",
    ar: "بعد تقييم نغمة، يمكنك الاستماع إلى تسجيل الجولة التي توقفها؛ ويُحذف عند بدء جولة جديدة أو عند خروجك من الدرس.",
    it: "Dopo che una nota è stata valutata, puoi ascoltare la registrazione di un giro che interrompi; viene eliminata quando inizia un nuovo giro o quando esci dalla lezione.",
    ko: "음이 평가된 뒤에는 직접 멈춘 회차의 녹음을 들을 수 있으며, 새 회차가 시작되거나 레슨을 나가면 삭제됩니다.",
    id: "Setelah sebuah nada dinilai, Anda bisa mendengarkan rekaman putaran yang Anda hentikan; rekaman dihapus saat putaran baru dimulai atau saat Anda keluar dari pelajaran.",
    pl: "Po ocenieniu nuty możesz odsłuchać nagranie podejścia, które zatrzymasz; jest usuwane, gdy zaczyna się nowe podejście lub gdy opuszczasz lekcję.",
    hi: "किसी स्वर का आकलन होने के बाद, आप जिस दौर को रोकते हैं उसकी रिकॉर्डिंग सुन सकते हैं; नया दौर शुरू होने पर या पाठ से बाहर निकलने पर वह हट जाती है।",
    "zh-Hans": "音符评估完成后，您可以收听自己停止的那一轮的录音；开始新的一轮或离开课时时，录音会被删除。",
  };
  /** The note closes with the app's own words for "the file is not uploaded" (FAQ.md answer 8 level). */
  const NOTE_APP_SAYS: Record<Locale, string> = {
    tr: "Uygulamanın kendi metni dosyanın yüklenmediğini söyler.",
    en: "The app's own text says it is not uploaded.",
    "es-419": "Según el propio texto de la app, no se sube.",
    "pt-BR": "Segundo o próprio texto do app, ele não é enviado.",
    de: "Laut dem eigenen Text der App wird sie nicht hochgeladen.",
    fr: "Selon le texte de l’application, il n’est pas envoyé.",
    ja: "アプリ自身の説明では、このファイルはアップロードされません。",
    ar: "ووفق نص التطبيق نفسه لا يُرفع.",
    it: "Secondo il testo dell'app stessa, non viene caricato.",
    ko: "앱 자체 안내에 따르면 이 파일은 업로드되지 않습니다.",
    id: "Menurut teks aplikasi sendiri, berkas itu tidak diunggah.",
    pl: "Według tekstu samej aplikacji nie jest wysyłany.",
    hi: "ऐप के अपने पाठ के अनुसार यह फ़ाइल अपलोड नहीं होती।",
    "zh-Hans": "据应用自身的说明，该文件不会上传。",
  };
  const noteEnd = (locale: Locale) => `${AGREED[locale]}${locale === "ja" || locale === "zh-Hans" ? "" : " "}${NOTE_APP_SAYS[locale]}`;

  it.each(SUPPORTED_LOCALES.filter((l) => l !== "en" && l !== "tr"))("%s: the note says the agreed sentence, the privacy translation keeps its three deletion conditions; the note quotes the app for 'not uploaded'", (locale) => {
    const catalogue = JSON.parse(read(`messages/content-${locale}.json`)) as Record<string, string>;
    const entries = Object.entries(catalogue).filter(([key]) => key.includes("Only if you turn on “Listen to my own recording”"));
    expect(entries, "privacy translation of the recording paragraph").toHaveLength(1);
    const privacy = entries[0][1];
    const value = note(locale);
    const [first, second, third, never] = OTHER[locale as keyof typeof OTHER];
    for (const piece of [first, second, third]) {
      // Leaving the lesson stays true in the agreed sentence; the two other old conditions are gone from the note.
      if (piece !== third) expect(value, `note has no old condition: ${piece}`).not.toContain(piece);
      expect(privacy, `privacy translation: ${piece}`).toContain(piece);
    }
    expect(privacy, `privacy translation: ${never}`).toContain(never);
    expect(value, `note has no flat: ${never}`).not.toContain(never);
    expect(value.endsWith(noteEnd(locale)), "agreed sentence, then the quote of the app").toBe(true);
    // WEB-245: the shared Korean fragment does not pin "does not leave the device"; the privacy side pins it here.
    if (locale === "ko") expect(privacy, "ko privacy: does not leave the device and is never uploaded").toContain("기기를 떠나지 않으며 절대 업로드되지 않습니다");
  });

  // Each piece must stand in the note AND in the privacy page source, so the two cannot drift apart silently.
  const SHARED: Record<"en" | "tr", { setting: string; offByDefault: string; file: string; deletion: string }> = {
    en: {
      setting: "“Listen to my own recording”",
      offByDefault: "(off by default)",
      file: "your last practice run is saved as a temporary audio file (WAV) on",
      deletion: "deleted when you start the next run, when a run fails or is abandoned, and when you leave the lesson",
    },
    tr: {
      setting: "“Kendi kaydımı dinle”",
      offByDefault: "(varsayılan kapalı)",
      file: "geçici bir ses dosyası (WAV) olarak saklanır",
      deletion: "sonraki tur başlayınca, tur başarısız olur ya da terk edilirse ve dersten çıkınca silinir",
    },
  };
  /** The privacy page's own "never uploaded": pinned on the page, kept out of the note as a flat claim. */
  const PRIVACY_NEVER = { en: "is never uploaded", tr: "hiçbir zaman yüklenmez" } as const;
  it.each(["en", "tr"] as const)("%s: setting, default and file match the privacy page, deletion is the agreed sentence; 'not uploaded' is the app's own text", (locale) => {
    const value = note(locale);
    const privacy = read("src/app/[locale]/privacy/motion/page.tsx");
    for (const [name, piece] of Object.entries(SHARED[locale])) {
      if (name === "deletion") expect(value, "note: old conditions").not.toContain(piece);
      else expect(value, `note: ${name}`).toContain(piece);
      expect(privacy, `privacy page: ${name}`).toContain(piece);
    }
    expect(privacy, "privacy page: never").toContain(PRIVACY_NEVER[locale]);
    expect(value, "note: no flat never").not.toContain(PRIVACY_NEVER[locale]);
    expect(value.endsWith(noteEnd(locale)), "agreed sentence, then the quote of the app").toBe(true);
    expect(value).toMatch(locale === "en" ? /\boptional\b/ : /İsteğe bağlı/);
  });

  it("keeps the rest of the note and adds no promise the privacy page does not make", () => {
    const english = note("en");
    const turkish = note("tr");
    expect(english.startsWith("An Ostinato membership opens the paid lessons in this app through the App Store. Eligible new subscribers start with a 14-day free trial; cancel in your store account. The app's own text says microphone audio is processed on your device and is not uploaded. ")).toBe(true);
    expect(turkish.startsWith("Ostinato üyeliği bu uygulamadaki ücretli dersleri App Store üzerinden açar. Uygun yeni aboneler 14 günlük ücretsiz denemeyle başlar; aboneliği mağaza hesabından iptal edebilirsin. Uygulamanın kendi metni mikrofon sesinin cihazında işlendiğini ve yüklenmediğini söyler. ")).toBe(true);
    // The only number is the trial length: no retention period in days or hours.
    expect(english.match(/\d+/g)).toEqual(["14"]);
    expect(turkish.match(/\d+/g)).toEqual(["14"]);
    expect(english).not.toMatch(/immediately|instantly|securely|encrypted|permanently/i);
    expect(turkish).not.toMatch(/hemen|anında|güvenli|şifreli|kalıcı olarak/i);
  });
});

describe("terms and support: only Ostinato is published today", () => {
  afterEach(nextTextsReset);
  /** The line of the terms names the Motion apps: they cover every Yula Lab product, "only Ostinato is published" would be untrue there. */
  const termsLine = source.notes.find(({ docs, text: line }) => docs.includes("terms") && line.en === "States that, of the Motion apps, only Ostinato is published today.")!.text;
  // The pages and this test take the sentence from the one shared function; the pinned wording is checked below.
  const sentence = (locale: Locale) => escaped(motionPublishedSentence(locale));
  const render = async (
    page: (props: { params: Promise<{ locale: string }> }) => Promise<React.ReactElement>,
    locale: string,
  ) => {
    const element = await page({ params: Promise.resolve({ locale }) });
    // Both pages take their copy from text(); the catalogue is passed only because the provider wants one.
    return renderToStaticMarkup(<NextIntlClientProvider locale={locale} messages={en} timeZone="Europe/Istanbul">{element}</NextIntlClientProvider>);
  };

  it("the sentence is the pinned Turkish and English wording with the store name of Ostinato", () => {
    expect(sentence("en")).toBe(escaped("Of these, only Ostinato: Music Practice is published in the App Store today; the others are not available yet."));
    expect(sentence("tr")).toBe(escaped("Bunlardan bugün yalnız Ostinato: Müzik Pratiği App Store'da yayımlıdır; diğerleri henüz kullanıma açık değildir."));
    for (const locale of SUPPORTED_LOCALES) {
      expect(sentence(locale), locale).toContain(escaped(MOTION_STORE_NAMES[locale][4]));
      expect(sentence(locale), locale).not.toContain("{app}");
      if (locale !== "en") expect(sentence(locale), `${locale} is only a copy of English`).not.toBe(sentence("en"));
    }
  });

  it.each(SUPPORTED_LOCALES)("%s terms, the next texts off: neither the sentence nor its line under \"What changed\"", async (locale) => {
    const html = await render(TermsPage, locale);
    expect(html).toContain("data-motion-terms");
    expect(count(html, sentence(locale))).toBe(0);
    expect(count(html, escaped(termsLine[locale]))).toBe(0);
  });

  it("terms, the next texts on: in every language once, inside the Motion special terms, and its line once", async () => {
    nextTextsOn();
    const next = (await import("@/app/[locale]/terms/page")).default;
    for (const locale of SUPPORTED_LOCALES) {
      const html = await render(next, locale);
      // The terms still in force stand below the next ones and do not say it.
      expect(count(html, sentence(locale)), locale).toBe(1);
      const motion = /<p data-motion-terms[^>]*>([\s\S]*?)<\/p>/.exec(html)?.[1];
      expect(motion, `${locale}: Motion special terms paragraph`).toBeTruthy();
      // "Of these" must follow a sentence about the Motion apps only. That sentence is the end of a longer text, so it is
      // named in the two source languages only; elsewhere the sentence must at least not open the paragraph.
      expect(motion!.indexOf(sentence(locale)), locale).toBeGreaterThan(0);
      if (locale === "en") expect(motion).toContain(`The Motion apps are not medical devices. ${sentence(locale)}`);
      if (locale === "tr") expect(motion).toContain(`Motion uygulamaları tıbbi cihaz değildir. ${sentence(locale)}`);
      expect(count(html, `<li>${escaped(termsLine[locale])}</li>`), locale).toBe(1);
    }
  });

  it.each(SUPPORTED_LOCALES)("%s support: once, opening the answer of the question that lists the five Motion apps", async (locale) => {
    const html = await render(SupportPage, locale);
    expect(count(html, sentence(locale))).toBe(1);
    const question = escaped(
      text(
        locale,
        "Motion uygulamaları (Choreia · Lissom · Gravita · JabLab · Ostinato) için de aynısı geçerli mi?",
        "Is this also true for the Motion apps (Choreia · Lissom · Gravita · JabLab · Ostinato)?",
      ),
    );
    const block = html.split("<details").find((part) => part.includes(question));
    expect(block, "Motion question").toBeTruthy();
    expect(block).toMatch(new RegExp(`<div[^>]*>${sentence(locale).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} `));
  });

  it("the three pages show the sentence in the pinned wording of the Turkish, English, German and Japanese catalogue (the shared function changed no text)", async () => {
    const pinned: Record<string, string> = {
      tr: "Bunlardan bugün yalnız Ostinato: Müzik Pratiği App Store'da yayımlıdır; diğerleri henüz kullanıma açık değildir.",
      en: "Of these, only Ostinato: Music Practice is published in the App Store today; the others are not available yet.",
      de: "Davon ist heute nur Ostinato: Musik üben im App Store veröffentlicht; die anderen sind noch nicht verfügbar.",
      ja: "このうち、現在 App Store で公開されているのは Ostinato: 音楽の練習 のみで、その他はまだご利用いただけません。",
    };
    for (const [locale, expected] of Object.entries(pinned)) {
      for (const [name, page] of [["privacy/motion", MotionPrivacyPage], ["delete-account/motion", MotionDeletePage], ["support", SupportPage]] as const) {
        const html = await render(page as Parameters<typeof render>[0], locale);
        expect(count(html, escaped(expected)), name + " " + locale).toBe(1);
      }
    }
  });

  it("the two Motion documents record the change; the published terms, which do not say it, have no such line", () => {
    const history = (doc: "terms" | "privacy-motion" | "delete-motion") => [
      ...LEGAL_VERSIONS[doc].current.changes.map((change) => change.tr + " | " + change.en),
      ...LEGAL_VERSIONS[doc].archive.flatMap((version) => version.changes.map(([tr, english]) => tr + " | " + english)),
    ];
    const shared = "Bugün yalnız Ostinato'nun yayımlı olduğunu söylüyor. | States that only Ostinato is published today.";
    expect(history("privacy-motion")).toContain(shared);
    expect(history("delete-motion")).toContain(shared);
    expect(history("terms").join(" ")).not.toMatch(/only Ostinato|yalnız Ostinato/);
    expect(termsLine.tr).toBe("Motion uygulamalarından bugün yalnız Ostinato'nun yayımlı olduğunu söylüyor.");
  });
});
