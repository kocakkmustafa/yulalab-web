import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SUPPORTED_LOCALES, type Locale } from "@/i18n/locales";
import { productShowcase } from "@/data/product-showcase";
import { LEGAL_VERSIONS } from "@/data/legal-versions";
import { text } from "@/lib/localized";

/**
 * Ostinato request of 2026-12-17 (source text: kocakkmustafa/ostinato `docs/support/FAQ.md`, answers 3, 8 and 10):
 * site copy is pulled back to what the app proves.
 *
 * 1. Motion privacy: "camera video is not recorded or uploaded" is not backed by an on-device network capture of the
 *    camera path (founder decision 2026-12-16); the camera part is closed in this release. The page keeps only
 *    "camera coaching is disabled in this release; the courses do not require camera permission".
 * 2. Ostinato "Is my audio sent anywhere?": no flat "No" (the network test does not cover native code or plugins and no
 *    on-device capture was done); "not uploaded" is quoted as the app's own text. The deletion list adds the crash
 *    leftover sweep that the store build 1.0.2 (c49654b6) and main both do when a lesson opens. "When the app goes to
 *    the background" and "the next time the app opens" are main-only (not in 1.0.2) and wait for the release (WEB-167).
 * 3. Ostinato "Does it replace a teacher?": the lesson content is awaiting expert review.
 */
const root = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");
const catalogue = (locale: Locale) => JSON.parse(read(`messages/content-${locale}.json`)) as Record<string, string>;
const SECONDARY = SUPPORTED_LOCALES.filter((locale) => locale !== "tr" && locale !== "en");

/** The retired camera-video sentence of each language, as it stood before this change. */
const RETIRED_CAMERA: Record<Locale, string> = {
  tr: "Kamera videosu kaydedilmez",
  en: "Camera video is not recorded",
  de: "Kameravideos werden weder aufgezeichnet",
  fr: "La vidéo n'est ni enregistrée",
  "es-419": "El video de la cámara no se graba",
  "pt-BR": "O vídeo da câmera não é gravado",
  ja: "カメラ映像を録画したりMotionサーバーにアップロードしたりしません",
  // The sentence opens with a shadda-and-fatha word; the escapes keep the stored mark order exact.
  ar: "يُسجَّل فيديو الكاميرا",
  it: "I video non vengono registrati",
  ko: "카메라 영상을 녹화하거나",
  id: "Video kamera tidak direkam",
  pl: "Wideo nie jest nagrywane",
  hi: "कैमरे का वीडियो रिकॉर्ड नहीं होता और Motion सर्वर पर अपलोड नहीं होता। Ostinato",
  "zh-Hans": "相机视频不会录制或上传至 Motion 服务器。在",
};

const PRIVACY_START_EN = "Camera coaching is disabled in this release; the courses do not require camera permission. In Ostinato's";

const ostinato = productShowcase.ostinato;
const answer = (question: string) => {
  const item = ostinato.faq.find((entry) => "question" in entry && entry.question.en === question);
  expect(item, question).toBeTruthy();
  return (item as { answer: { tr: string; en: string } }).answer;
};

describe("Motion privacy: the camera stays at what the release proves", () => {
  it("tr and en: the page keeps 'disabled in this release' and drops the camera-video sentence", () => {
    const page = read("src/app/[locale]/privacy/motion/page.tsx");
    expect(page).toContain("Bu sürümde kamera koçluğu kapalıdır; kurslar kamera izni gerektirmez. Ostinato'nun");
    expect(page).toContain(PRIVACY_START_EN);
    expect(page).not.toContain(RETIRED_CAMERA.tr);
    expect(page).not.toContain(RETIRED_CAMERA.en);
  });

  it.each(SECONDARY)("%s: the privacy translation drops the camera-video sentence", (locale) => {
    const entries = Object.entries(catalogue(locale)).filter(([key]) => key.startsWith("Camera coaching is disabled in this release"));
    expect(entries, "one privacy paragraph entry").toHaveLength(1);
    const [key, value] = entries[0];
    expect(key.startsWith(PRIVACY_START_EN)).toBe(true);
    expect(value).not.toContain(RETIRED_CAMERA[locale]);
    expect(value).not.toBe(key);
  });

  it("the privacy version of 2026-12-17 names the removal", () => {
    const current = LEGAL_VERSIONS["privacy-motion"].current;
    expect(current.date).toBe("2026-12-17");
    expect(current.changes.map((change) => change.en).join(" ")).toContain("camera video is not recorded or uploaded to Motion servers was removed");
  });
});

describe("Ostinato FAQ answers stay inside the proof", () => {
  const audio = answer("Is my audio sent anywhere?");
  const teacher = answer("Does it replace a teacher?");

  it("the audio answer has no flat 'No' and quotes the app for 'not uploaded'", () => {
    expect(audio.en.startsWith("No")).toBe(false);
    expect(audio.tr.startsWith("Hayır")).toBe(false);
    expect(audio.en).toContain("the app's own text says it is not uploaded");
    expect(audio.tr).toContain("uygulamanın kendi metni sesin yüklenmediğini söyler");
  });

  it("the audio answer lists the deletion points of the store build, with the crash sweep, and not the main-only ones", () => {
    expect(audio.en).toContain("deleted when you start the next run, when a run fails or is abandoned, and when you leave the lesson; any leftover after a crash is cleared the next time you open a lesson");
    expect(audio.tr).toContain("sonraki tur başlayınca, tur başarısız olur ya da terk edilirse ve dersten çıkınca silinir; çökmeden kalan artık bir sonraki ders açılışında temizlenir");
    // WEB-167: these two wait for the next Ostinato release.
    expect(audio.en).not.toMatch(/background|the app opens/i);
    expect(audio.tr).not.toMatch(/arka plan|uygulama açıl/i);
  });

  it("the teacher answer says the lesson content is awaiting expert review", () => {
    expect(teacher.en).toContain("Lesson content is awaiting expert review");
    expect(teacher.tr).toContain("Ders içeriği uzman incelemesi bekliyor");
  });

  it.each(SECONDARY)("%s: both answers are translated, without a flat 'No' on audio", (locale) => {
    for (const value of [audio, teacher]) {
      const translated = text(locale, value.tr, value.en);
      expect(translated, value.en).not.toBe(value.en);
    }
    const before: Record<string, string> = {
      de: "Nein.", fr: "Non.", "es-419": "No.", "pt-BR": "Não.", ja: "いいえ。", ar: "لا.", it: "No.", ko: "아니요.",
      id: "Tidak.", pl: "Nie.", hi: "नहीं।", "zh-Hans": "不会。",
    };
    expect(text(locale, audio.tr, audio.en).startsWith(before[locale])).toBe(false);
    expect(text(locale, audio.tr, audio.en)).toContain("WAV");
  });
});
