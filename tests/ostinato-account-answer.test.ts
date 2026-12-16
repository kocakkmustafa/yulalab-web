import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { productShowcase } from "@/data/product-showcase";

/**
 * WEB-240: the Ostinato FAQ answer to "Do I need an account?" says what the published app does: free lessons need
 * no account, the account is for subscribing or restoring, lesson progress stays on the device (it is not synced).
 * The old shared answer promised that an account "carries your progress", which is false for Ostinato; the four
 * unpublished Motion apps no longer carry an account question at all (a present-tense claim about an app nobody can
 * install cannot be verified).
 */
const root = process.cwd();
const QUESTION = "Do I need an account?";
const OLD_EN = "No. Free lessons open without an account; you only need one for a subscription and to carry your progress.";
const OLD_TR = "Hayır. Ücretsiz dersler hesapsız açılır; hesap yalnız abonelik ve ilerlemeni taşımak için gerekir.";

/** The retired translation of OLD_EN in each catalogue, as it stood before WEB-240 (pinned as text: CI has no history). */
const OLD_TRANSLATIONS: Record<string, string> = {
  ar: "لا. تُفتح الدروس المجانية دون حساب؛ ولا تحتاج إلى حساب إلا للاشتراك ولنقل تقدّمك.",
  de: "Nein. Kostenlose Lektionen öffnen sich ohne Konto; Sie brauchen eines nur für ein Abonnement und um Ihren Fortschritt mitzunehmen.",
  "es-419": "No. Las lecciones gratuitas se abren sin cuenta; solo necesitas una para suscribirte y para llevar tu progreso contigo.",
  fr: "Non. Les leçons gratuites s’ouvrent sans compte ; vous n’en avez besoin que pour un abonnement et pour emporter votre progression avec vous.",
  hi: "नहीं। मुफ़्त पाठ बिना खाते के खुलते हैं; खाता केवल सदस्यता और अपनी प्रगति साथ ले जाने के लिए चाहिए।",
  id: "Tidak. Pelajaran gratis terbuka tanpa akun; akun hanya diperlukan untuk berlangganan dan membawa kemajuan Anda.",
  it: "No. Le lezioni gratuite si aprono senza account; ti serve solo per un abbonamento e per portare con te i tuoi progressi.",
  ja: "いいえ。無料レッスンはアカウントなしで利用できます。アカウントが必要なのは、サブスクリプションと進捗の引き継ぎのときだけです。",
  ko: "아니요. 무료 레슨은 계정 없이 열립니다. 계정은 구독과 진행 상황을 이어 가는 데에만 필요합니다.",
  pl: "Nie. Bezpłatne lekcje otwierają się bez konta; konto jest potrzebne tylko do subskrypcji i przenoszenia postępów.",
  "pt-BR": "Não. As aulas gratuitas abrem sem conta; você só precisa de uma para assinar e para levar seu progresso com você.",
  "zh-Hans": "不需要。免费课时无需账户即可打开；只有订阅和延续学习进度时才需要账户。",
};

/** Per locale, the fragment that says lesson progress stays on this device (taken from the catalogue text). */
const STAYS_ON_DEVICE: Record<string, string> = {
  ar: "ويبقى تقدّمك في الدروس على هذا الجهاز",
  de: "bleibt auf diesem Gerät",
  "es-419": "se queda en este dispositivo",
  fr: "reste sur cet appareil",
  hi: "इसी डिवाइस पर रहती है",
  id: "tetap ada di perangkat ini",
  it: "restano su questo dispositivo",
  ja: "この端末に残ります",
  ko: "이 기기에 남습니다",
  pl: "pozostają na tym urządzeniu",
  "pt-BR": "fica neste dispositivo",
  "zh-Hans": "保留在此设备上",
};

/** The sentence mark that closes the answer in each language: a full stop, except Hindi and the two CJK languages. */
const SENTENCE_MARK = (locale: string) => (locale === "hi" ? "।" : locale === "ja" || locale === "zh-Hans" ? "。" : ".");

const ostinatoAnswer = () => productShowcase.ostinato.faq.find((item) => item.question.en === QUESTION)!;
const catalogue = (locale: string) =>
  JSON.parse(fs.readFileSync(path.join(root, `messages/content-${locale}.json`), "utf8")) as Record<string, string>;

describe("Ostinato account answer", () => {
  it("English and Turkish say progress stays on the device and drop the old claim", () => {
    const { answer } = ostinatoAnswer();
    expect(answer.en).toContain("your lesson progress stays on this device");
    expect(answer.tr).toContain("ders ilerlemen bu cihazda kalır");
    expect(answer.en).not.toContain("carry your progress");
    expect(answer.tr).not.toContain("ilerlemeni taşımak");
    expect(answer.en).not.toMatch(/sync|all your devices|forever/i);
  });

  it("each of the twelve catalogues has its own translation of the new answer", () => {
    const en = ostinatoAnswer().answer.en;
    for (const [locale, old] of Object.entries(OLD_TRANSLATIONS)) {
      const cat = catalogue(locale);
      expect(cat[en], `${locale} translated`).toBeTruthy();
      expect(cat[en], `${locale} not English`).not.toBe(en);
      expect(cat[en], `${locale} not the old translation`).not.toBe(old);
      expect(cat[en], `${locale} says progress stays on this device`).toContain(STAYS_ON_DEVICE[locale]);
      // Nothing may follow it: the answer ends with that clause and the sentence mark (no contradicting clause appended).
      expect(cat[en].endsWith(STAYS_ON_DEVICE[locale] + SENTENCE_MARK(locale)), `${locale} ends with the stays-on-device clause`).toBe(true);
      // WEB-245: the English answer does not say "only"; the Simplified Chinese one must not bring 才 ("only then") back.
      if (locale === "zh-Hans") expect(cat[en], "zh-Hans answer has no 才").not.toContain("才");
      expect(cat[OLD_EN], `${locale} old key removed`).toBeUndefined();
    }
  });

  it("the four unpublished apps carry no account question", () => {
    for (const slug of ["jablab", "gravita", "lissom", "choreia"]) {
      const faq = productShowcase[slug].faq;
      expect(faq.some((item) => item.question.en === QUESTION), slug).toBe(false);
      expect(faq.some((item) => item.answer.en === OLD_EN || item.answer.tr === OLD_TR), slug).toBe(false);
    }
  });
});
