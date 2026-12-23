import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * WEB-241: the site must not say in the present tense what is not true today (only Ostinato is published, in the App Store
 * only; no other Motion app is published; no Motion+ membership is sold). Three kinds, each guarded in all 14 languages:
 *  (i)   Google Play for a Motion app ("where an app is offered there, Google Play");
 * Since YL-024b6 (2026-12-22) the four unpublished apps are "in research" and carry none of these claims at all
 * (tests/research-products.test.ts); this file keeps guarding the shared store price note and the support FAQ answer.
 * Surfaces: `en` and `tr` are read from the page source; the other twelve from messages/content-<lang>.json,
 * keyed by the English sentence of the source. Legal pages (terms, privacy, deletion) are not changed here; see roadmap
 * row WEB-241 (founder decision on legal pages).
 */
const root = process.cwd();
const read = (p: string) => fs.readFileSync(path.join(root, p), "utf8");
const LOCALES = ["en", "tr", "de", "fr", "es-419", "pt-BR", "it", "pl", "id", "ja", "ko", "zh-Hans", "ar", "hi"] as const;

/** The redundant "where it is offered" clause that was removed from the Motion+ sentence and must not come back. */
const RETIRED_WHERE_OFFERED: Record<string, string> = {
  "en": "where it is offered",
  "tr": "sunulduğu yerde",
  "de": "wo es angeboten wird",
  "fr": "là où il est proposé",
  "es-419": "donde se ofrece",
  "pt-BR": "onde é oferecido",
  "it": "dove è offerto",
  "pl": "tam gdzie jest oferowan",
  "id": "jika ditawarkan",
  "ja": "提供される場合、これを提供する",
  "ko": "제공되는 경우 이를 제공하는",
  "zh-Hans": "如有提供",
  "ar": "حيثما يُقدَّم",
  "hi": "जहाँ उपलब्ध हो",
};
const GOOGLE_PLAY_QUALIFIER: Record<string, string> = {
  "en": "where an app is offered there, Google Play",
  "tr": "uygulama orada sunuluyorsa Google Play",
  "de": "wo die App dort angeboten wird, Google Play",
  "fr": "si l’application y est proposée, Google Play",
  "es-419": "si la aplicación se ofrece allí, Google Play",
  "pt-BR": "se o aplicativo for oferecido lá, pelo Google Play",
  "it": "se l’app vi è offerta, Google Play",
  "pl": "jeśli aplikacja jest tam dostępna, Google Play",
  "id": "jika aplikasinya ditawarkan di sana, Google Play",
  "ja": "アプリが提供されている場合はGoogle Playで",
  "ko": "앱이 제공되는 경우 Google Play를",
  "zh-Hans": "如应用在 Google Play 上架",
  "ar": "إن كان التطبيق متاحًا فيه",
  "hi": "यदि ऐप वहाँ उपलब्ध है",
};
const OLD_GOOGLE_PLAY: Record<string, string> = {
  "en": "through the App Store and Google Play, and the price",
  "tr": "Abonelik App Store ve Google Play üzerinden alınır,",
  "de": "über den App Store und Google Play gekauft",
  "fr": "via l’App Store et Google Play,",
  "es-419": "a través de App Store y Google Play,",
  "pt-BR": "pela App Store e pelo Google Play,",
  "it": "tramite App Store e Google Play e",
  "pl": "przez App Store i Google Play,",
  "id": "melalui App Store dan Google Play,",
  "ja": "サブスクリプションはApp StoreとGoogle Playで購入でき",
  "ko": "구독은 App Store와 Google Play를 통해 구매하며",
  "zh-Hans": "订阅通过 App Store 和 Google Play 购买，",
  "ar": "تُشترى الاشتراكات عبر App Store وGoogle Play،",
  "hi": "सदस्यताएँ App Store और Google Play के ज़रिए खरीदी जाती हैं,",
};
const FREE_LESSONS_QUALIFIER: Record<string, string> = {
  "en": "where an app offers free lessons",
  "tr": "bir uygulama ücretsiz ders sunuyorsa",
  "de": "wo eine App kostenlose Lektionen anbietet",
  "fr": "là où une application propose des leçons gratuites",
  "es-419": "donde una aplicación ofrece lecciones gratuitas",
  "pt-BR": "onde um aplicativo oferece aulas gratuitas",
  "it": "dove un’app offre lezioni gratuite",
  "pl": "tam, gdzie aplikacja oferuje bezpłatne lekcje",
  "id": "jika sebuah aplikasi menawarkan pelajaran gratis",
  "ja": "アプリが無料レッスンを提供している場合",
  "ko": "앱이 무료 레슨을 제공하는 경우",
  "zh-Hans": "应用提供免费课时的",
  "ar": "وحيثما يقدّم التطبيق دروسًا مجانية",
  "hi": "जहाँ ऐप मुफ़्त पाठ उपलब्ध कराता है",
};
const OLD_FREE_LESSONS: Record<string, string> = {
  "en": "free lessons can be used without an account.",
  "tr": "ücretsiz dersler hesap açmadan kullanılabilir.",
  "de": "kostenlose Lektionen lassen sich ohne Konto nutzen.",
  "fr": "les leçons gratuites peuvent être utilisées sans compte.",
  "es-419": "las lecciones gratuitas se pueden usar sin cuenta.",
  "pt-BR": "as aulas gratuitas podem ser usadas sem conta.",
  "it": "le lezioni gratuite si possono usare senza account.",
  "pl": "z bezpłatnych lekcji można korzystać bez konta.",
  "id": "pelajaran gratis dapat digunakan tanpa akun.",
  "ja": "共有します。無料レッスンはアカウントなしで利用できます。",
  "ko": "무료 레슨은 계정 없이 이용할 수 있습니다.",
  "zh-Hans": "免费课时无需账户即可使用。",
  "ar": "ويمكن استخدام الدروس المجانية دون حساب.",
  "hi": "मुफ़्त पाठ बिना खाते के इस्तेमाल किए जा सकते हैं।",
};
/** "The first lessons of every course are free" in the support answer: qualified by "in a published app". */
const FIRST_LESSONS_QUALIFIED: Record<string, string> = {
  "en": "The first lessons of every course are free in a published app;",
  "tr": "Yayımlanmış bir uygulamada her kursun ilk dersleri ücretsizdir;",
  "de": "sind in einer veröffentlichten App kostenlos;",
  "fr": "sont gratuites dans une application publiée ;",
  "es-419": "son gratuitas en una aplicación publicada;",
  "pt-BR": "são gratuitas em um aplicativo publicado;",
  "it": "sono gratuite in un'app pubblicata;",
  "pl": "są bezpłatne w opublikowanej aplikacji;",
  "id": "di aplikasi yang sudah dipublikasikan;",
  "ja": "公開されたアプリでは、すべてのコースで最初のレッスンが無料で、",
  "ko": "공개된 앱에서 모든 코스의 첫 레슨들은 무료이며,",
  "zh-Hans": "在已发布的应用中，每门课程的前几节课时均免费；",
  "ar": "في أي تطبيق منشور؛",
  "hi": "प्रकाशित ऐप में हर पाठ्यक्रम के पहले पाठ मुफ़्त हैं;",
};

type Catalogue = Record<string, string>;
const catalogue = (locale: string): Catalogue => JSON.parse(read(`messages/content-${locale}.json`)) as Catalogue;

/** Every `tr: "..."` / `en: "..."` literal of a source file that contains the fragment. */
function literals(source: string, lang: "tr" | "en", fragment: string): string[] {
  const found: string[] = [];
  for (const m of source.matchAll(new RegExp(`^\\s+${lang}: "(.*)",$`, "gm"))) if (m[1].includes(fragment)) found.push(m[1]);
  return found;
}

describe("present tense only for what is published (WEB-241)", () => {
  /** SHOWCASE_LABELS.storePriceNote (shown on the four unpublished pages, shared with Ostinato): [old fragment, qualified fragment]. */
  const STORE_NOTE: Record<string, readonly [string, string]> = {
    "en": ["App Store or Google Play applies", "App Store or, where an app is offered there, Google Play applies"],
    "tr": ["App Store'da ya da Google Play'de", "App Store'da ya da, uygulama orada sunuluyorsa, Google Play'de"],
    "de": ["im App Store oder bei Google Play", "im App Store oder, wo die App dort angeboten wird, bei Google Play"],
    "fr": ["l’App Store ou Google Play", "l’App Store ou, si l’application y est proposée, sur Google Play"],
    "es-419": ["App Store o Google Play", "App Store o, si la aplicación se ofrece allí, en Google Play"],
    "pt-BR": ["App Store ou no Google Play", "App Store ou, se o aplicativo for oferecido lá, no Google Play"],
    "it": ["nell'App Store o su Google Play", "nell'App Store o, se l’app vi è offerta, su Google Play"],
    "pl": ["App Store lub Google Play", "App Store lub, jeśli aplikacja jest tam dostępna, Google Play"],
    "id": ["App Store atau Google Play", "App Store atau, jika aplikasinya ditawarkan di sana, Google Play"],
    "ja": ["App Store または Google Play", "App Store、またはアプリが提供されている場合は Google Play"],
    "ko": ["App Store 또는 Google Play", "App Store 또는, 앱이 제공되는 경우 Google Play"],
    "zh-Hans": ["App Store 或 Google Play", "App Store 或（如应用在 Google Play 上架）Google Play"],
    "ar": ["App Store أو Google Play", "App Store أو في Google Play إن كان التطبيق متاحًا فيه"],
    "hi": ["App Store या Google Play", "App Store में, और यदि ऐप वहाँ उपलब्ध है तो Google Play में भी"],
  };
  /** The full Hindi note (WEB-253 g): a fragment check cannot see a doubled "में भी में" or a lost tail. */
  const STORE_NOTE_HI = "कीमतें देश के अनुसार बदल सकती हैं; App Store में, और यदि ऐप वहाँ उपलब्ध है तो Google Play में भी दिखाई गई कीमत ही लागू होती है।";

  it.each(LOCALES)("%s: the shared store price note qualifies Google Play", (locale) => {
    const source = read("src/data/product-showcase.ts");
    const [old, qualified] = STORE_NOTE[locale];
    if (locale === "en" || locale === "tr") {
      const [line] = literals(source, locale, locale === "en" ? "Prices can vary by country" : "Fiyatlar ülkeye göre");
      expect(line, "storePriceNote literal").toBeTruthy();
      expect(line).toContain(qualified);
      expect(line).not.toContain(old);
    } else {
      const cat = catalogue(locale);
      // The key is the English source read from product-showcase.ts itself (WEB-253 h), not a copy kept here.
      const enLiterals = literals(source, "en", "Prices can vary by country");
      expect(enLiterals, "one English storePriceNote literal").toHaveLength(1);
      const storeNoteEn = enLiterals[0];
      expect(cat[storeNoteEn], "catalogue entry").toContain(qualified);
      expect(cat[storeNoteEn]).not.toContain(old);
      expect(Object.keys(cat).filter((k) => k.startsWith("Prices can vary by country")), "no stale key").toEqual([storeNoteEn]);
      if (locale === "hi") {
        expect(cat[storeNoteEn]).toBe(STORE_NOTE_HI);
        expect(cat[storeNoteEn]).not.toContain("में भी में");
      }
    }
  });

  /** The support answer in a language: `en` and `tr` from the page source, the others from the catalogue keyed by the page's English. */
  const supportSource = read("src/app/[locale]/support/page.tsx");
  const trStart = supportSource.indexOf('"Motion uygulamaları isteğe bağlı tek bir hesabı paylaşır');
  const enStart = supportSource.indexOf('"The Motion apps share one optional account');
  const supportTr = supportSource.slice(trStart + 1, supportSource.indexOf('", "', trStart));
  const supportEn = supportSource.slice(enStart + 1, supportSource.indexOf('"))}', enStart));
  const supportAnswer = (locale: string): string => {
    if (locale === "tr") return supportTr;
    if (locale === "en") return supportEn;
    const value = catalogue(locale)[supportEn];
    expect(value, "catalogue entry for the page's English answer").toBeTruthy();
    return value;
  };

  it("the support answer source was found", () => {
    expect(trStart, "tr").toBeGreaterThan(0);
    expect(enStart, "en").toBeGreaterThan(0);
    expect(supportTr.length).toBeGreaterThan(400);
    expect(supportEn.length).toBeGreaterThan(400);
  });

  it.each(LOCALES)("%s: the support answer qualifies Google Play, free lessons and the first lessons", (locale) => {
    const answer = supportAnswer(locale);
    expect(answer, "Google Play qualifier").toContain(GOOGLE_PLAY_QUALIFIER[locale]);
    expect(answer, "free lessons qualifier").toContain(FREE_LESSONS_QUALIFIER[locale]);
    expect(answer, "first lessons qualifier").toContain(FIRST_LESSONS_QUALIFIED[locale]);
    expect(answer, "no unqualified Google Play").not.toContain(OLD_GOOGLE_PLAY[locale]);
    expect(answer, "no unqualified free lessons").not.toContain(OLD_FREE_LESSONS[locale]);
    expect(answer, "redundant Motion+ clause").not.toContain(RETIRED_WHERE_OFFERED[locale]);
  });
});
