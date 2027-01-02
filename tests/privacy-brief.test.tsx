import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { PRIVACY_BRIEF_DAYS, PRIVACY_BRIEF_PAGES, type PrivacyBriefPage } from "@/data/privacy-brief-switch";
import { SUPPORTED_LOCALES, type Locale } from "@/i18n/locales";
import { PRIVACY_BRIEF, privacyBriefDayProblems, privacyBriefProblems, type PrivacyBrief } from "@/lib/privacy-brief";

vi.mock("next-intl/server", () => ({ setRequestLocale: vi.fn() }));
vi.mock("@/i18n/navigation", () => ({ Link: "a" }));

/** WEBSITE-M50: the "in brief" block under the date of the privacy pages. Switched off; here both states are read. */
const PAGES: Record<PrivacyBriefPage, () => Promise<unknown>> = {
  privacy: () => import("@/app/[locale]/privacy/page"),
  "privacy-lifeos": () => import("@/app/[locale]/privacy/lifeos/page"),
  "privacy-motion": () => import("@/app/[locale]/privacy/motion/page"),
  "privacy-braavolabs": () => import("@/app/[locale]/privacy/braavolabs/page"),
  "privacy-burunfarki": () => import("@/app/[locale]/privacy/burunfarki/page"),
};
/** Not later than the published version of any of the pages. */
const DAY = "2026-10-20";
const escaped = (value: string) => renderToStaticMarkup(<>{value}</>);

async function render(page: PrivacyBriefPage, locale: Locale): Promise<string> {
  const { default: Page } = (await PAGES[page]()) as { default: (props: { params: Promise<{ locale: string }> }) => Promise<ReactElement> };
  return renderToStaticMarkup(<NextIntlClientProvider locale={locale} messages={{}}>{await Page({ params: Promise.resolve({ locale }) })}</NextIntlClientProvider>);
}
/** Only this page has its block. */
function switchOn(page: PrivacyBriefPage, day: string) {
  vi.resetModules();
  vi.doMock("@/data/privacy-brief-switch", () => ({ PRIVACY_BRIEF_PAGES, PRIVACY_BRIEF_DAYS: { ...Object.fromEntries(PRIVACY_BRIEF_PAGES.map((name) => [name, null])), [page]: day } }));
}
afterEach(() => {
  vi.doUnmock("@/data/privacy-brief-switch");
  vi.resetModules();
});

describe("the lines", () => {
  it.each([
    ["privacy", "Verinin nasıl işlendiği ürüne göre değişir; LifeOS, Braavolabs ve Motion uygulamalarının sayfaları aşağıda. · Bu site üçüncü taraf analitik betiği yüklemez.",
      "How data is processed differs by product; the pages for LifeOS, Braavolabs and the Motion apps are below. · This site loads no third-party analytics script."],
    ["privacy-lifeos", "Kayıtlarınız cihazınızda saklanır. · Özelliklerin çoğunu hesap açmadan kullanabilirsiniz; Apple Health ve Health Connect verisi sunucuya gönderilmez. · Hesap, satın alma, çökme raporu, sesli giriş, isteğe bağlı yapay zekâ ve destek için bazı veriler işlenir; bir kısmı hizmet sağlayıcılara gider. · Kripto fiyatlarını kullanırsanız varlık kodları ve IP adresiniz CoinGecko'ya ulaşır; Hugging Face anahtarı kaydederseniz anahtar doğrulama için Hugging Face'e gönderilir.",
      "Your records are stored on your device. · Most features work without an account; Apple Health and Health Connect data is not sent to a server. · For accounts, purchases, crash reports, voice input, optional AI and support, some data is processed; part of it goes to service providers. · If you use crypto prices, asset codes and your IP address reach CoinGecko; if you save a Hugging Face key, the key is sent to Hugging Face to verify it."],
    ["privacy-motion", "Hesap açarsanız e-posta, parola, isteğe bağlı görünen ad, doğum ayı ve yılı, ülke ve abonelik kayıtları işlenir; açmadan da misafir olarak kullanabilirsiniz. · Güvenlik ve işletim için IP adresi, IP'den çıkan yaklaşık konum, cihaz yazılımı bilgisi ve istek kayıtları tutulur; veli onayında velinin e-posta adresi, destekte yazışmalarınız da işlenir. · Ostinato mikrofonu yalnız siz başlatınca dinler, ses yüklenmez; reklam ve analitik izleme yok. · Hesabınızı uygulamadan silebilirsiniz; bu, mağaza aboneliğini iptal etmez.",
      "If you create an account we process email, password, an optional display name, birth month and year, country and subscription records; you can also stay a guest. · For security and operation we keep the IP address, the approximate location derived from it, device software details and request logs; for a parental approval the parent's email address, and for support your correspondence, are processed too. · Ostinato listens only when you start the microphone and audio is not uploaded; no advertising or analytics tracking. · You can delete your account in the app; that does not cancel a store subscription."],
    ["privacy-braavolabs", "Verinizi reklam veya model eğitimi için kullanmıyoruz. · Ödemeyi mağaza alır; biz abonelik durumunu ve makbuz doğrulamasını görürüz. · Hesabınızı silebilirsiniz; ortak çalışma alanındaki bazı kayıtlar kalır. · Kendi anahtarınızı eklemediyseniz yapay zekâ istekleri Anthropic'e, sınırlı başlangıç çalıştırmalarında Groq'a; eklediyseniz seçtiğiniz sağlayıcıya gider.",
      "We do not use your data for advertising or model training. · The store takes the payment; we see the subscription status and receipt check. · You can delete your account; some records of a shared workspace stay. · Without your own key, AI requests go to Anthropic, and in limited starter runs to Groq; with your key, to the provider you choose."],
    ["privacy-burunfarki", "Hesap bilgileriniz, uygulamadaki kullanımınız, abonelik seviyeniz ve anonim çökme raporları işlenir. · Verinizi reklam için kullanmıyoruz ve satmıyoruz. · Hesabınızı silebilirsiniz; bazı günlük ve yedek kayıtları ayrıca değerlendirilir.",
      "We process your account details, use of the app, subscription level and anonymous crash reports. · No advertising use and no sale. · You can delete your account; some logs and backups are handled separately."],
  ] as const)("%s: Turkish and English are the approved words", (page, tr, en) => {
    expect(PRIVACY_BRIEF.pages[page].map((line) => line.tr).join(" · ")).toBe(tr);
    expect(PRIVACY_BRIEF.pages[page].map((line) => line.en).join(" · ")).toBe(en);
  });

  it("are whole and the same in all languages, and no page is missing", () => {
    expect(privacyBriefProblems()).toEqual([]);
    expect(Object.keys(PRIVACY_BRIEF.pages).sort()).toEqual([...PRIVACY_BRIEF_PAGES].sort());
    // Names are what a translation must not lose.
    for (const line of Object.values(PRIVACY_BRIEF.pages).flat()) {
      for (const name of line.en.match(/LifeOS|Braavolabs|Motion|Ostinato|Apple Health|Health Connect|CoinGecko|Hugging Face|Anthropic|Groq|IP/g) ?? []) {
        for (const locale of SUPPORTED_LOCALES) expect(line[locale].replaceAll("-", " "), locale).toContain(name);
      }
      expect(new Set(SUPPORTED_LOCALES.map((locale) => line[locale])).size).toBe(SUPPORTED_LOCALES.length);
    }
  });

  it.each([
    ["a missing language", (b: PrivacyBrief) => { delete (b.pages.privacy[1] as Partial<Record<Locale, string>>).ko; }, "privacy 1 ko: missing"],
    ["a page without a line", (b: PrivacyBrief) => { b.pages["privacy-motion"] = []; }, "privacy-motion: no line"],
    ["an open mark", (b: PrivacyBrief) => { b.pages.privacy[0].fr += " [Made-up open point.]"; }, "privacy 0 fr: an open mark"],
    ["a value nobody fills in", (b: PrivacyBrief) => { for (const locale of SUPPORTED_LOCALES) b.pages.privacy[0][locale] += " {host}"; }, "privacy 0: a value nobody fills in"],
  ])("refuse %s", (_name, change, problem) => {
    const brief = structuredClone(PRIVACY_BRIEF);
    change(brief);
    expect(privacyBriefProblems(brief)).toEqual([problem]);
  });
});

describe("the day", () => {
  it.each([
    ["the day of the version", "2026-10-30", []],
    ["a day before it", "2026-10-29", []],
    ["a day after it", "2026-10-31", ["privacy: the page needs a version of 2026-10-31 or later, it has 2026-10-30"]],
    ["no day", "2026-02-30", ["privacy: not a day: 2026-02-30"]],
    ["a day still to come", "2026-12-01", ["privacy: still to come: 2026-12-01", "privacy: the page needs a version of 2026-12-01 or later, it has 2026-10-30"]],
  ])("%s", (_name, day, problems) => {
    expect(privacyBriefDayProblems("privacy", day, "2026-10-30", "2026-11-15")).toEqual(problems);
  });
});

describe.each(PRIVACY_BRIEF_PAGES)("the page %s", (page) => {
  it("has no block while it has no day", async () => {
    expect(PRIVACY_BRIEF_DAYS[page]).toBeNull();
    for (const locale of SUPPORTED_LOCALES) {
      const html = await render(page, locale);
      expect(html).not.toContain("data-privacy-brief");
      expect(html).not.toContain('"in-brief"');
    }
  }, 60_000);

  it("with its day: the block stands right under the date, and nothing else changes", async () => {
    const before = Object.fromEntries(await Promise.all(SUPPORTED_LOCALES.map(async (locale) => [locale, await render(page, locale)])));
    switchOn(page, DAY);
    for (const locale of SUPPORTED_LOCALES) {
      const html = await render(page, locale);
      const [block] = html.match(/<aside[^>]*data-privacy-brief[\s\S]*?<\/aside>/)!;
      expect(block).toContain(`data-privacy-brief="${page}"`);
      expect(block).toContain(`<h2 id="in-brief"`);
      expect(block).toContain(escaped(PRIVACY_BRIEF.heading[locale]));
      expect([...block.matchAll(/<li>(.*?)<\/li>/g)].map((match) => match[1])).toEqual(PRIVACY_BRIEF.pages[page].map((line) => escaped(line[locale])));
      expect(html.replace(block, "")).toBe(before[locale]);
      expect(html.slice(0, html.indexOf(block))).toMatch(/<\/time><\/(?:div|p)>$/);
      expect(html.slice(0, html.indexOf(block)).match(/<time/g)).toHaveLength(1);
    }
  }, 60_000);

  it("from the day of its version on, whatever that is: the block on that day, no page on the day after it", async () => {
    const version = /<time dateTime="(\d{4}-\d{2}-\d{2})"/.exec(await render(page, "en"))![1];
    const after = new Date(Date.parse(`${version}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    switchOn(page, version);
    expect(await render(page, "en")).toContain(`data-privacy-brief="${page}"`);
    switchOn(page, after);
    await expect(render(page, "en")).rejects.toThrow(`${page}: the page needs a version of ${after} or later, it has ${version}`);
  }, 60_000);
});
