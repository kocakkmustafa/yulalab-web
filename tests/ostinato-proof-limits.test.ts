import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SUPPORTED_LOCALES, type Locale } from "@/i18n/locales";
import { productShowcase } from "@/data/product-showcase";
import { ostinato as project } from "@/data/projects/ostinato";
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
 * 4. Round 2 (same day, review finding 1 of #379): the rest of the Ostinato copy (product card, project description and
 *    highlight, product page lede, pitch and note) and the audio answer quote the app for "processed on your device" and
 *    "not uploaded", as FAQ.md answer 8 does; the app's own-recording text says "It is not uploaded", so the site no
 *    longer says "never". The Motion privacy page is not changed here (its 2026-12-17 version is already taken).
 */
const root = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");
const catalogue = (locale: Locale) => JSON.parse(read(`messages/content-${locale}.json`)) as Record<string, string>;
const SECONDARY = SUPPORTED_LOCALES.filter((locale) => locale !== "tr" && locale !== "en");
const count = (haystack: string, needle: string) => haystack.split(needle).length - 1;

/** The retired camera-video sentence of each language, as it stood before this change. */
const RETIRED_CAMERA: Record<Locale, string> = {
  tr: "Kamera videosu kaydedilmez",
  en: "Camera video is not recorded",
  de: "Kameravideos werden weder aufgezeichnet",
  fr: "La vidéo n'est ni enregistrée",
  "es-419": "El video de la cámara no se graba",
  "pt-BR": "O vídeo da câmera não é gravado",
  ja: "カメラ映像を録画したりMotionサーバーにアップロードしたりしません",
  // The sentence opens with a shadda-and-fatha word; the fragment is copied byte for byte from the stored text.
  ar: "يُسجَّل فيديو الكاميرا",
  it: "I video non vengono registrati",
  ko: "카메라 영상을 녹화하거나",
  id: "Video kamera tidak direkam",
  pl: "Wideo nie jest nagrywane",
  hi: "कैमरे का वीडियो रिकॉर्ड नहीं होता और Motion सर्वर पर अपलोड नहीं होता। Ostinato",
  "zh-Hans": "相机视频不会录制或上传至 Motion 服务器。在",
};

const PRIVACY_START_EN = "Camera coaching is disabled in this release; the courses do not require camera permission. In Ostinato ";

const ostinato = productShowcase.ostinato;
const answer = (question: string) => {
  const item = ostinato.faq.find((entry) => "question" in entry && entry.question.en === question);
  expect(item, question).toBeTruthy();
  return (item as { answer: { tr: string; en: string } }).answer;
};

describe("Motion privacy: the camera stays at what the release proves", () => {
  it("tr and en: the page keeps 'disabled in this release' and drops the camera-video sentence", () => {
    const page = read("src/app/[locale]/privacy/motion/page.tsx");
    expect(page).toContain("Bu sürümde kamera koçluğu kapalıdır; kurslar kamera izni gerektirmez. Ostinato'da");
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
    // The newest earlier version since the wording on the measured lessons came on top.
    const [version] = LEGAL_VERSIONS["privacy-motion"].archive;
    expect(version.date).toBe("2026-12-17");
    expect(version.changes.map(([, en]) => en).join(" ")).toContain("camera video is not recorded or uploaded to Motion servers was removed");
  });
});

describe("Ostinato FAQ answers stay inside the proof", () => {
  const audio = answer("Is my audio sent anywhere?");
  const teacher = answer("Does it replace a teacher?");

  it("the audio answer has no flat 'No' and quotes the app for 'not uploaded'", () => {
    expect(audio.en.startsWith("No")).toBe(false);
    expect(audio.tr.startsWith("Hayır")).toBe(false);
    expect(audio.en).toContain("the app's own text says it is not uploaded");
    expect(audio.tr).toContain("Uygulamanın kendi metni sesin cihazında işlendiğini ve yüklenmediğini söyler");
    expect(audio.en.startsWith("The app's own text says audio is processed on your device and is not uploaded.")).toBe(true);
  });

  it("the audio answer says when the recording is deleted in the decided words, and not the main-only points", () => {
    // Decided by the founder on 2027-01-01; the crash leftover stays on the privacy page, not in this answer.
    expect(audio.en).toContain("Once a note has been assessed, you can listen to the recording of a run you stop; it is deleted when a new run starts or when you leave the lesson.");
    expect(audio.tr).toContain("Nota değerlendirildikten sonra durdurduğun turun kaydını dinleyebilirsin; yeni tur başlayınca ya da dersten çıkınca silinir.");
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

describe("the rest of the Ostinato copy quotes the app for 'not uploaded' (round 2)", () => {
  type Pair = { tr: string; en: string };
  const card = ostinato.features.find((feature) => feature.body.en.startsWith("You start the microphone yourself."));
  const highlight = project.features.find((feature) => feature.description.en.startsWith("Live camera practice is off. In measured lessons"));
  const audio = answer("Is my audio sent anywhere?");
  /** Copy read through text(): its twelve other languages live in messages/content-<locale>.json. */
  const viaCatalogue: Record<string, Pair> = {
    "project description": project.description,
    "project highlight": highlight!.description,
    "product card title": card!.title,
    "product card": card!.body,
    "audio answer": audio,
  };
  const page = (locale: Locale) =>
    (JSON.parse(read(`messages/${locale}.json`)) as { product: { ostinato: Record<string, string> } }).product.ostinato;
  const PAGE_KEYS = ["lede", "pitch1Body", "note"] as const;
  /** "The app's own text says" in each language, written without its first letter so both cases match. */
  const APP_SAYS: Record<Exclude<Locale, "en" | "tr">, string> = {
    de: "aut dem eigenen Text der App",
    fr: "elon le texte de l",
    "es-419": "egún el propio texto de la app",
    "pt-BR": "egundo o próprio texto do app",
    it: "econdo il testo dell'app stessa",
    pl: "edług tekstu samej aplikacji",
    id: "enurut teks aplikasi sendiri",
    ja: "アプリ自身の説明では",
    ko: "앱 자체 안내에 따르면",
    "zh-Hans": "据应用自身的说明",
    ar: "وفق نص التطبيق نفسه",
    hi: "ऐप के अपने पाठ के अनुसार",
  };

  /** The retired "never uploaded" of each language (the privacy translation keeps it; the copy here must not). */
  const NEVER: Record<Exclude<Locale, "en" | "tr">, string> = {
    de: "nie hochgeladen",
    fr: "jamais envoy",
    "es-419": "nunca se sube",
    "pt-BR": "nunca é enviado",
    it: "mai caricato",
    pl: "nigdy nie jest wysyłany",
    id: "tidak pernah diunggah",
    ja: "アップロードされることはありません",
    ko: "절대 업로드되지 않습니다",
    "zh-Hans": "绝不会被上传",
    ar: "لا يُرفع أبدًا",
    hi: "कभी अपलोड नहीं होती",
  };

  it("finds the card and the highlight", () => {
    expect(card, "product card").toBeTruthy();
    expect(highlight, "project highlight").toBeTruthy();
  });

  it("en and tr: every 'uploaded' / 'yüklen' sits in a sentence that quotes the app; no 'never', no 'audio stays'", () => {
    const english = [...Object.values(viaCatalogue).map((pair) => pair.en), ...PAGE_KEYS.map((key) => page("en")[key])];
    const turkish = [...Object.values(viaCatalogue).map((pair) => pair.tr), ...PAGE_KEYS.map((key) => page("tr")[key])];
    for (const value of english) {
      expect(count(value, "uploaded"), value).toBe(count(value.toLowerCase(), "the app's own text says"));
      expect(value).not.toMatch(/never uploaded|Your practice stays|Audio stays/);
    }
    // The founder decided this one sentence of the highlight on 2027-01-01; anywhere else it stays forbidden.
    const DECIDED = "Ses cihazında kalır. ";
    expect(highlight!.description.tr).toContain(DECIDED);
    for (const whole of turkish) {
      const value = whole === highlight!.description.tr ? whole.replace(DECIDED, "") : whole;
      expect(count(value, "yüklen"), value).toBe(count(value.toLocaleLowerCase("tr"), "uygulamanın kendi metni"));
      expect(value).not.toMatch(/hiçbir zaman yüklenmez|hiçbir yere yüklenmez|Ses cihazında kalır|Pratiğin cihazında/);
    }
    expect(card!.title.en).toBe("The microphone and your own recording.");
    expect(page("en").lede.endsWith("Your lesson progress stays on your device.")).toBe(true);
    expect(page("tr").lede.endsWith("Ders ilerlemen cihazında kalır.")).toBe(true);
  });

  it.each(SECONDARY)("%s: each text quotes the app as often as the English one, and is translated", (locale) => {
    const says = APP_SAYS[locale as keyof typeof APP_SAYS];
    for (const [name, pair] of Object.entries(viaCatalogue)) {
      const translated = text(locale, pair.tr, pair.en);
      expect(translated, `${name} translated`).not.toBe(pair.en);
      expect(count(translated, says), name).toBe(count(pair.en.toLowerCase(), "the app's own text says"));
      expect(translated, `${name}: no 'never'`).not.toContain(NEVER[locale as keyof typeof NEVER]);
    }
    for (const key of PAGE_KEYS) {
      const value = page(locale)[key];
      expect(value, `${key} translated`).not.toBe(page("en")[key]);
      expect(value, `${key}: no 'never'`).not.toContain(NEVER[locale as keyof typeof NEVER]);
      expect(count(value, says), key).toBe(count(page("en")[key].toLowerCase(), "the app's own text says"));
    }
  });
});
