import "./helpers/texts-before";
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { text } from "@/lib/localized";
import { company } from "@/data/company";
import { MOTION_STORE_NAMES } from "@/data/motion-store-names";
import MotionAccountDeletionPage, { generateMetadata } from "@/app/[locale]/delete-account/motion/page";
import MotionPrivacyPage from "@/app/[locale]/privacy/motion/page";

vi.mock("next-intl/server", () => ({ setRequestLocale: vi.fn() }));
vi.mock("@/i18n/navigation", () => ({ Link: "a" }));

const escaped = (value: string) => renderToStaticMarkup(<>{value}</>);
const render = async (
  page: (props: { params: Promise<{ locale: string }> }) => Promise<React.ReactElement>,
  locale: string,
) => {
  const element = await page({ params: Promise.resolve({ locale }) });
  return renderToStaticMarkup(<NextIntlClientProvider locale={locale} messages={{}}>{element}</NextIntlClientProvider>);
};

// English store names; every locale renders its own listing names from MOTION_STORE_NAMES.
const APPS_EN = [
  "Choreia: Learn to Dance",
  "Lissom: Yoga & Mobility",
  "Gravita: Skills & Strength",
  "JabLab: Shadow Training",
  "Ostinato: Music Practice",
];

// Sentences the deletion page shares with privacy/motion; both pages must render the same text.
const SHARED: Array<[string, string]> = [
  ["Motion hesabını ve verilerini silme", "Delete a Motion account and its data"],
  [
    "Tek Motion hesabı tüm Motion uygulamalarında ortaktır; silme hepsini birden etkiler. Çevrimdışı bir cihaz, internete bağlanıp uygulamayı açana kadar o hesabın yerel geçmişini tutar ve silme kaydını gördüğünde temizler; silme kanıtı yoksa yerel veriyi silmez.",
    "One Motion account is shared by all Motion apps, so deletion affects all of them. An offline device keeps that account's local history until it is online and the app is opened; it then clears the history after seeing the deletion receipt and never deletes local data without that proof.",
  ],
  [
    "Hesap silindiğinde sunucudaki ürün verileri hemen silinir. Yedekler sağlayıcımızın yedekleme düzenine göre kısa süreyle tutulur; bir yedekten geri dönülürse, o tarihten sonra silinen hesapları yeniden silmeyi amaçlarız.",
    "When an account is deleted, its product data on the server is deleted immediately. Backups are kept for a short period under our provider's backup schedule; if a backup is ever restored, we aim to delete again the accounts deleted after that point.",
  ],
  ["Sağlayıcı günlükleri: ilgili sağlayıcının kendi saklama süresine göre.", "Provider logs: according to each provider's own retention period."],
  [
    "Destek yazışmaları: talebinizi yanıtlamak ve sonuçlandırmak için gerektiği sürece saklanır; silinmesini support@yulalab.com adresinden isteyebilirsiniz, talebi en geç 30 gün içinde sonuçlandırırız.",
    "Support conversations: kept for as long as needed to answer and resolve your request; you can ask for them to be deleted at support@yulalab.com, and we complete the request within 30 days at the latest.",
  ],
  [
    "Silme kaydı (hesap kimliğinin tek yönlü özeti): diğer cihazların silmeyi tanıması için 3 yıl.",
    "Deletion receipt (one-way digest of the account ID): kept for 3 years so other devices can recognise the deletion.",
  ],
];

describe.each(SUPPORTED_LOCALES)("Motion account deletion page (%s)", (locale) => {
  it("names the five apps and the publisher, and links the email request without the app", async () => {
    const html = await render(MotionAccountDeletionPage, locale);
    const apps = MOTION_STORE_NAMES[locale];
    expect(apps).toHaveLength(5);
    if (locale === "en") expect(apps).toEqual(APPS_EN);
    for (const app of apps) expect(html).toContain(escaped(app));
    expect(html).not.toContain("Mobility &amp; Yoga");
    expect(html).toContain(escaped(company.legalName));
    expect(html).not.toContain("{publisher}");
    expect(html).toContain('href="mailto:support@yulalab.com?subject=Motion%20account%20deletion"');
    const steps = /<ol[^>]*data-motion-deletion-steps[^>]*>(.*?)<\/ol>/s.exec(html)?.[1] ?? "";
    expect(steps.match(/<li>/g)).toHaveLength(3);
  });

  it("renders the deletion and retention sentences exactly as privacy/motion does", async () => {
    const [page, privacy] = await Promise.all([render(MotionAccountDeletionPage, locale), render(MotionPrivacyPage, locale)]);
    for (const [tr, en] of SHARED) {
      const sentence = escaped(text(locale, tr, en));
      expect(page).toContain(sentence);
      expect(privacy).toContain(sentence);
    }
  });

  it("says after the app list that only Ostinato is published today, on both pages, in this language", async () => {
    const [page, privacy] = await Promise.all([render(MotionAccountDeletionPage, locale), render(MotionPrivacyPage, locale)]);
    const sentence = escaped(
      text(
        locale,
        "Bunlardan bugün yalnız {app} App Store'da yayımlıdır; diğerleri henüz kullanıma açık değildir.",
        "Of these, only {app} is published in the App Store today; the others are not available yet.",
        { app: MOTION_STORE_NAMES[locale][4] },
      ),
    );
    expect(sentence).toContain(escaped(MOTION_STORE_NAMES[locale][4]));
    expect(sentence).not.toContain("{app}");
    for (const html of [page, privacy]) {
      expect(html).toContain(sentence);
      expect(html.indexOf(sentence)).toBeGreaterThan(html.indexOf(escaped(MOTION_STORE_NAMES[locale][4])));
    }
    if (locale === "en") expect(sentence).toContain("Of these, only Ostinato: Music Practice is published in the App Store today; the others are not available yet.");
  });

  it("is canonical at /delete-account/motion in this language", async () => {
    const metadata = await generateMetadata({ params: Promise.resolve({ locale }) });
    expect(metadata.alternates?.canonical).toBe(locale === "en" ? "/delete-account/motion" : `/${locale}/delete-account/motion`);
  });
});
