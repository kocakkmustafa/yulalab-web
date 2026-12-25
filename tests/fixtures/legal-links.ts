// YL-027: every address through which an app, a store or a mail sends somebody to a legal, support, deletion or
// product page. The store FIELDS come from the one record (`storeAddressReads`, src/data/public-registry.ts); the
// lists below hold what that record does not: links inside the released apps, links in the store descriptions, links
// in mails, and old addresses. Only the three released products are listed. tests/legal-links.test.tsx opens each one the way a visitor would.
// A new app version, store text or mail with another address changes this file in the same PR.
import { storeAddressReads } from "../../src/data/public-registry";
import { SUPPORTED_LOCALES, type Locale } from "../../src/i18n/locales";
import { mailPageUrl } from "../../src/server/mail-render";

export type LinkedProduct = "lifeos" | "braavolabs" | "ostinato";
export type LinkKind = "home" | "privacy" | "terms" | "support" | "deletion" | "product" | "consent";
export type LegalLink = {
  /** Where the link stands. */
  from: string;
  product: LinkedProduct;
  kind: LinkKind;
  /** Language of the visitor who follows it. */
  language: Locale;
  /** Language the page must open in: the one the address names, English where it names none. Another language is one step away (language-line.ts). */
  opensIn: Locale;
  url: string;
};

const SITE = "https://yulalab.com";
/** On our site an address without a language is the English page, for everybody. */
const named = (url: string, language: Locale): Locale =>
  url === SITE || (url.startsWith(`${SITE}/`) && !SUPPORTED_LOCALES.some((l) => l === new URL(url).pathname.split("/")[1])) ? "en" : language;
const perLanguage = (from: string, product: LinkedProduct, kind: LinkKind, url: string | ((l: Locale) => string), opensIn: (l: Locale) => Locale = (l) => l): LegalLink[] =>
  SUPPORTED_LOCALES.map((language) => {
    const address = typeof url === "string" ? url : url(language);
    return { from, product, kind, language, opensIn: named(address, opensIn(language)), url: address };
  });

/** Links inside the released apps. */
const APP_LINKS: LegalLink[] = [
  ...perLanguage("LifeOS 1.6.1 app", "lifeos", "terms", `${SITE}/terms`),
  ...perLanguage("LifeOS 1.6.1 app", "lifeos", "privacy", `${SITE}/privacy/lifeos`),
  ...perLanguage("Ostinato 1.0.2 app", "ostinato", "terms", `${SITE}/terms`),
  ...perLanguage("Ostinato 1.0.2 app", "ostinato", "privacy", `${SITE}/privacy/motion`),
  ...perLanguage("Braavolabs 1.2.0 app, sign-up", "braavolabs", "terms", "https://braavolabs.com/terms"),
  ...perLanguage("Braavolabs 1.2.0 app, sign-up", "braavolabs", "privacy", "https://braavolabs.com/privacy"),
  ...perLanguage("Braavolabs 1.2.0 app, plans", "braavolabs", "terms", "https://www.braavolabs.com/terms"),
  ...perLanguage("Braavolabs 1.2.0 app, plans", "braavolabs", "privacy", "https://www.braavolabs.com/privacy"),
];

/** A store text with two addresses: the Turkish one, and the English one for everybody else. */
const turkishOrEnglish = (l: Locale): Locale => (l === "tr" ? "tr" : "en");

/** Links in the App Store descriptions, as read on 2026-12-22. */
const DESCRIPTION_LINKS: LegalLink[] = [
  ...(["tr", "en"] as const).flatMap((language): LegalLink[] => [
    { from: "LifeOS App Store description", product: "lifeos", kind: "terms", language, opensIn: language, url: `${SITE}/${language}/terms` },
    { from: "LifeOS App Store description", product: "lifeos", kind: "privacy", language, opensIn: language, url: `${SITE}/${language}/privacy/lifeos` },
  ]),
  ...perLanguage("Braavolabs App Store description", "braavolabs", "terms", (l) => `${SITE}${l === "tr" ? "" : "/en"}/terms`, turkishOrEnglish),
  ...perLanguage("Braavolabs App Store description", "braavolabs", "privacy", (l) => `${SITE}${l === "tr" ? "" : "/en"}/privacy/braavolabs`, turkishOrEnglish),
  ...perLanguage("Ostinato App Store description", "ostinato", "terms", `${SITE}/terms`),
  ...perLanguage("Ostinato App Store description", "ostinato", "privacy", `${SITE}/privacy/motion`),
];

/** Links in mails. */
const MAIL_LINKS: LegalLink[] = [
  ...perLanguage("Motion parental-consent mail", "ostinato", "consent", `${SITE}/motion/consent`),
  ...perLanguage("Motion parental-consent mail", "ostinato", "privacy", `${SITE}/privacy/motion`),
  ...perLanguage("site mail", "lifeos", "privacy", (l) => mailPageUrl(l, "/privacy/lifeos")),
];

/** Old addresses, and the address the old LifeOS legal site forwards to. */
const OLD_LINKS: LegalLink[] = [
  ...perLanguage("old LifeOS legal site", "lifeos", "privacy", `${SITE}/privacy/lifeos`),
  ...perLanguage("old LifeOS legal site", "lifeos", "terms", `${SITE}/terms`),
  ...perLanguage("old address", "ostinato", "privacy", `${SITE}/privacy/ostinato`),
  ...perLanguage("old address", "ostinato", "privacy", (l) => `${SITE}/${l}/privacy/ostinato`),
  ...perLanguage("old address", "braavolabs", "deletion", `${SITE}/delete-account/braavolabs`),
  ...perLanguage("old address", "braavolabs", "deletion", (l) => `${SITE}/${l}/delete-account/braavolabs`),
];

const FIELD_KIND = { privacyPolicy: "privacy", privacyChoices: "deletion", support: "support", marketing: "product" } as const;

/** Fields that hold the English address: for everybody, or for everybody but Turkish visitors. Every other field with a language in it must name the visitor's. */
const ENGLISH_FIELDS: Record<string, (l: Locale) => Locale> = {
  "braavolabs apple privacyPolicy": turkishOrEnglish,
  "ostinato apple support": turkishOrEnglish,
  "ostinato google-play privacyPolicy": () => "en",
  "ostinato google-play privacyChoices": () => "en",
};
/** The one product field that holds our home page instead of the product's page. */
const HOME_FIELD = "ostinato google-play marketing";

/** The store fields. Google Play holds one value for everybody, so all 14 languages follow the same address. */
export function storeFieldLinks(reads = storeAddressReads): LegalLink[] {
  return reads.flatMap((read) =>
    Object.entries(read.languages).flatMap(([key, fields]) => {
      const languages = key === "default" ? [...SUPPORTED_LOCALES] : [(key === "en-US" ? "en" : key) as Locale];
      return (Object.keys(FIELD_KIND) as (keyof typeof FIELD_KIND)[]).flatMap((field) => {
        const value = fields[field];
        if (value.state !== "set") return [];
        const url = value.url.startsWith("/") ? `${SITE}${value.url}` : value.url;
        const key = `${read.product} ${read.store} ${field}`;
        return languages.map((language): LegalLink => ({
          from: `${read.store} ${field}`, product: read.product as LinkedProduct, kind: key === HOME_FIELD ? "home" : FIELD_KIND[field],
          language, opensIn: named(url, ENGLISH_FIELDS[key]?.(language) ?? language), url,
        }));
      });
    }),
  );
}

export const LEGAL_LINKS: readonly LegalLink[] = [
  ...storeFieldLinks(), ...APP_LINKS, ...DESCRIPTION_LINKS, ...MAIL_LINKS, ...OLD_LINKS,
];
