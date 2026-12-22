import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { helpAnchor, supportProductFaq } from "@/data/support-faq";

/**
 * YL-028: the Ostinato answers on /support agree with Ostinato's own FAQ source.
 *
 * tests/fixtures/ostinato-faq.source.md is an extract of docs/support/FAQ.md of the Ostinato app: the statements our
 * answers rest on, and a hash per section; its head names the commit. Renew it after that file changes, or before a new
 * Ostinato version goes to the store:
 *   node scripts/renew-ostinato-faq.mjs <path to a clone of the Ostinato app> <commit>
 * Then run this test. Every statement (split at . ; :) of an answer must stand in the source section it belongs to, in
 * Turkish and in English. A statement in our own words is listed in OWN_WORDS with the source words it rests on, one that
 * rests on the published app alone in PUBLISHED_ONLY. The page describes the published version; its proofs stand in
 * docs/operations/help-questions.md.
 */
const copy = readFileSync(new URL("./fixtures/ostinato-faq.source.md", import.meta.url), "utf8");

type Lang = "en" | "tr";
const plain = (s: string) => s.replace(/[“”]/g, '"').replace(/[’]/g, "'").replace(/\s+/g, " ").toLowerCase().trim();
const sections = new Map(
  copy.split(/^## /m).slice(1).map((part) => {
    const kept = (tag: string) => [...part.matchAll(new RegExp(`^- ${tag}: (.*)$`, "gm"))].map((m) => plain(m[1])).join("\n");
    return [Number.parseInt(part, 10), { en: kept("EN"), tr: kept("TR") }] as const;
  }),
);

/** Our question id → number of the source section. */
const SECTION_OF: Record<string, number> = {
  courses: 1, download: 2, teacher: 3, membership: 4, restore: 5, cancel: 6, audio: 8, "not-heard": 9, camera: 10,
  languages: 11, "sign-in": 12, "delete-account": 13, progress: 15, tuner: 16, "crash-reports": 18,
};

/** Source sections that are not a question on the page: 7 and 14 are not asked here, 17 is the page itself. */
const NOT_A_QUESTION = [7, 14, 17];

type PerLang<T> = Record<string, Partial<Record<Lang, T>>>;
/** Statement on the page (start of it) → words of the source section it rests on. */
const OWN_WORDS: PerLang<Record<string, string>> = {
  // These three answers are the product page's own words; the product page and this page share one text.
  download: { en: { "Ostinato is on the App Store": "Ostinato is offered in the App Store" } },
  teacher: {
    en: {
      "Ostinato accompanies your regular practice": "It works next to lessons with a teacher",
      "No music teacher has signed it off yet": "No music teacher has signed off the lesson content",
    },
    tr: {
      "Ostinato düzenli pratiğine eşlik eder": "Ostinato bir pratik aracıdır",
      "bir öğretmenle çalışmayı tamamlar": "Bir öğretmenle yapılan çalışmanın yanında kullanılabilir",
      "henüz bir müzik öğretmeni onaylamış değil": "Ders içeriğini bir müzik öğretmeni onaylamış değildir",
    },
  },
  audio: {
    en: {
      "The app's own text says audio is processed": "The app's own text says audio is processed on this device and is not uploaded",
      "If you turn on listening to your own recording": "one practice run is saved as a temporary audio file (WAV)",
      "the app's own text says it is not uploaded": "The app's own text says the file is not uploaded",
      "it is deleted when you start the next run": "The file is deleted when the next run starts, when a run fails or is abandoned, when you leave the lesson",
    },
    tr: {
      "Uygulamanın kendi metni sesin": "Uygulamanın kendi metni sesin bu cihazda işlendiğini, yüklenmediğini",
      "Kendi kaydını dinlemeyi açarsan": "geçici bir ses dosyası (WAV) olarak tutulur",
      "uygulamanın kendi metni bu dosyanın yüklenmediğini söyler": "Uygulamanın kendi metni dosyanın yüklenmediğini söyler",
      "dosya sonraki tur başlayınca": "Dosya sonraki tur başladığında, bir tur hata verdiğinde ya da yarıda bırakıldığında, dersten çıktığında",
    },
  },
  restore: {
    en: { "In Settings, open": "Open the membership page and tap \"Restore purchases\"" },
    tr: { "Ayarlar'da": "Üyelik sayfasını aç ve \"Satın almaları geri yükle\"ye dokun" },
  },
  cancel: {
    en: {
      "In Settings, open": "On the membership page, tap \"Manage subscription in the store\"",
      "You cancel on the store's page": "it opens the subscription page of the App Store or Google Play, where you can cancel",
    },
    tr: {
      "Ayarlar'da": "Üyelik sayfasında \"Mağazada aboneliği yönet\"e dokun",
      "İptal mağazanın sayfasında yapılır": "App Store ya da Google Play'in abonelik sayfasını açar, iptali orada yaparsın",
    },
  },
  "not-heard": {
    en: { "Check the microphone": "It shows whether microphone access is on and what usually helps" },
    tr: { "Mikrofonu kontrol et": "Mikrofon erişiminin açık olup olmadığını ve genellikle neyin işe yaradığını gösterir" },
  },
  camera: {
    en: {
      No: "The camera is optional",
      "Live camera practice is closed": "In this version the camera part of the lessons is closed",
    },
    tr: {
      Hayır: "Kamera isteğe bağlıdır",
      "Gitar kursu kamera olmadan": "gitar kursu da kamera olmadan çalışır",
      "Bu sürümde canlı kamera pratiği kapalıdır": "Bu sürümde derslerin kamera bölümü kapalıdır",
    },
  },
  "sign-in": {
    en: {
      "Sign-up, password reset and sending the e-mail again": "Sign-up, password reset and \"resend e-mail\" use the same e-mail",
      "To sign in or sign out, open Settings": "Open Settings, then the account button, to sign in, sign out",
    },
    tr: { "Giriş ya da çıkış yapmak için Ayarlar'ı": "Giriş yapmak, çıkış yapmak" },
  },
};
/** Start of a statement that is read from the published app, not from the source; proof in help-questions.md. */
const PUBLISHED_ONLY: PerLang<string[]> = {
  audio: {
    en: ["any leftover after a crash is cleared", "details are in the Motion privacy policy"],
    tr: ["çökmeden kalan artık", "ayrıntılar Motion gizlilik politikasında"],
  },
  "delete-account": { en: ['Settings, account, "'], tr: ['Ayarlar, hesap, "'] },
};

/** Whole words only: a short statement such as "no" must not be found inside "not". */
const holds = (source: string, statement: string) =>
  new RegExp(`(?<![\\p{L}\\p{N}])${statement.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "u").test(source);
const statements = (answer: string) => plain(answer).split(/[.;:](?:\s|$)/).map((s) => s.trim()).filter(Boolean);
const ostinato = supportProductFaq().find((product) => product.slug === "ostinato")!;

describe("Ostinato answers against its own FAQ source", () => {
  it("accounts for every source section and every question on the page", () => {
    const used = [...Object.values(SECTION_OF), ...NOT_A_QUESTION].sort((a, b) => a - b);
    expect(used).toEqual([...sections.keys()]);
    expect(Object.keys(SECTION_OF).sort()).toEqual(ostinato.items.map((item) => item.id).sort());
  });

  describe.each(ostinato.items.map((item) => [helpAnchor("ostinato", item.id), item] as const))("%s", (_anchor, item) => {
    it.each(["en", "tr"] as const)("says nothing the source does not say (%s)", (lang) => {
      const source = sections.get(SECTION_OF[item.id])!;
      const own = Object.entries(OWN_WORDS[item.id]?.[lang] ?? {});
      const published = PUBLISHED_ONLY[item.id]?.[lang] ?? [];
      const listed = [...own.map(([start]) => start), ...published].map(plain);
      const said = statements(item.answer[lang]);
      expect(said.filter((s) => !holds(source[lang], s) && !listed.some((start) => s.startsWith(start)))).toEqual([]);
      for (const start of listed) expect(said.some((s) => s.startsWith(start)), `unused entry: ${start}`).toBe(true);
      for (const [start, basis] of own) expect(source[lang], `basis of: ${start}`).toContain(plain(basis));
    });
  });
});
