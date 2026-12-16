import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * WEB-241: the site must not say in the present tense what is not true today (only Ostinato is published, in the App Store
 * only; no other Motion app is published; no Motion+ membership is sold). Three kinds, each guarded in all 14 languages:
 *  (i)   Google Play for a Motion app (support FAQ: subscriptions are bought through the App Store and, where an app is
 *        offered there, Google Play);
 *  (ii)  Motion+ (the four unpublished product pages and the support FAQ: "where it is offered");
 *  (iii) free lessons of an unpublished app (support FAQ: "where an app offers free lessons").
 * Legal pages (terms, privacy, deletion) are not changed here; see the WEB-241 report (DECISION NEEDED).
 * Each table holds the qualifier fragment in the language of the page, and the retired unqualified wording that must not return.
 */
const root = process.cwd();
const read = (p: string) => fs.readFileSync(path.join(root, p), "utf8");
const LOCALES = ["en", "tr", "de", "fr", "es-419", "pt-BR", "it", "pl", "id", "ja", "ko", "zh-Hans", "ar", "hi"] as const;
const APPS = ["gravita", "lissom", "jablab", "choreia"] as const;

const MOTION_PLUS_QUALIFIER: Record<string, string> = {
  "en": "where it is offered, applies only in",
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
  "zh-Hans": "如有提供，仅适用于",
  "ar": "حيثما يُقدَّم",
  "hi": "जहाँ उपलब्ध हो",
};
const OLD_MOTION_PLUS: Record<string, readonly string[]> = {
  "en": ["Motion+ applies only in", "Motion+, which applies only in"],
  "tr": ["Motion+ yalnız onu sunan"],
  "de": ["Motion+ gilt nur in Motion-Apps"],
  "fr": ["Motion+ ne s’applique que", "Motion+, qui ne s’applique que"],
  "es-419": ["Motion+ solo es válido", "Motion+, que solo es válido"],
  "pt-BR": ["o Motion+ vale apenas", "Motion+, que vale apenas"],
  "it": ["Motion+ vale solo", "Motion+, che vale solo"],
  "pl": ["Motion+ obowiązuje tylko", "Motion+, które obowiązuje tylko"],
  "id": ["Motion+ hanya berlaku", "Motion+, yang hanya berlaku"],
  "ja": ["Motion+は、これを提供する"],
  "ko": ["Motion+는 이를 제공하는"],
  "zh-Hans": ["Motion+ 仅适用于提供该功能的"],
  "ar": ["ولا يسري Motion+ إلا", "Motion+، الذي لا يسري إلا"],
  "hi": ["Motion+ केवल उन Motion ऐप"],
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
  "zh-Hans": "应用在 Google Play 上架时",
  "ar": "إن كان التطبيق متاحًا فيه",
  "hi": "ऐप के उपलब्ध होने पर Google Play",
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

const SUPPORT_KEY = "The Motion apps share one optional account";

/** The support FAQ answer in a language: the English key itself, Turkish from the page source, others from the catalogue. */
function supportAnswer(locale: string): string {
  if (locale === "tr") return read("src/app/[locale]/support/page.tsx");
  const german = JSON.parse(read("messages/content-de.json")) as Record<string, string>;
  const key = Object.keys(german).find((k) => k.startsWith(SUPPORT_KEY));
  expect(key, "support answer key").toBeTruthy();
  if (locale === "en") return key!;
  const catalogue = JSON.parse(read(`messages/content-${locale}.json`)) as Record<string, string>;
  return catalogue[key!];
}

describe("present tense only for what is published (WEB-241)", () => {
  it.each(LOCALES)("%s: Motion+ is qualified on the four unpublished product pages", (locale) => {
    const messages = JSON.parse(read(`messages/${locale}.json`)) as { product: Record<string, Record<string, string>> };
    for (const app of APPS) {
      for (const field of ["pitch3Body", "note"]) {
        const value = messages.product[app][field];
        expect(value, `${app}.${field}: qualifier`).toContain(MOTION_PLUS_QUALIFIER[locale]);
        for (const retired of OLD_MOTION_PLUS[locale]) expect(value, `${app}.${field}: unqualified`).not.toContain(retired);
      }
    }
  });

  it.each(LOCALES)("%s: the support answer qualifies Google Play, Motion+ and free lessons", (locale) => {
    const answer = supportAnswer(locale);
    expect(answer, "Google Play qualifier").toContain(GOOGLE_PLAY_QUALIFIER[locale]);
    expect(answer, "free lessons qualifier").toContain(FREE_LESSONS_QUALIFIER[locale]);
    expect(answer, "Motion+ qualifier").toContain(MOTION_PLUS_QUALIFIER[locale]);
    expect(answer, "no unqualified Google Play").not.toContain(OLD_GOOGLE_PLAY[locale]);
    expect(answer, "no unqualified free lessons").not.toContain(OLD_FREE_LESSONS[locale]);
    for (const retired of OLD_MOTION_PLUS[locale]) expect(answer, "unqualified Motion+").not.toContain(retired);
  });
});
