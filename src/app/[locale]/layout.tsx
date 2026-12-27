import type { Metadata, Viewport } from "next";
import { notFound } from "next/navigation";
import { Activity, Fragment } from "react";
import { NextIntlClientProvider, hasLocale } from "next-intl";
import { getMessages, getTranslations, setRequestLocale } from "next-intl/server";
import { pickMessages, SHELL_MESSAGE_PATHS } from "@/i18n/client-namespaces";
import { IBM_Plex_Mono } from "next/font/google";
import "../globals.css";
import { Header } from "@/components/layout/Header";
import { Footer } from "@/components/layout/Footer";
import { PageTransition } from "@/components/layout/PageTransition";
import { SiteEffects } from "@/components/layout/SiteEffects";
import { FontPreload } from "@/components/layout/FontPreload";
import { LanguageLine, SavedLanguage } from "@/components/layout/LanguageLine";
import { LanguagesWithoutScript } from "@/components/layout/LanguagesWithoutScript";
import { InlineScript } from "@/components/common/InlineScript";
import { StructuredData } from "@/components/common/StructuredData";
import { routing } from "@/i18n/routing";
import { DEFAULT_LOCALE, localeAlternates, OG_LOCALES, localePath } from "@/i18n/locales";
import { ogImagePath } from "@/app/opengraph-image/paths";
import { siteOrigin } from "@/lib/site-origin";
import { previewRobots } from "@/lib/preview-robots";
import { company } from "@/data/company";
import { studioEnabled } from "@/server/studio-surface";
import { ThemeProvider } from "@/components/theme/ThemeProvider";
import { THEME_BOOTSTRAP, THEME_COLORS } from "@/lib/theme";
import { fieldSpeedScript } from "@/lib/field-speed";
import { MEASUREMENT_TEXTS } from "@/data/measurement-choice-texts";
import { activePurposes } from "@/lib/measurement-choice";

// W1: tek govde+baslik ailesi Hanken Grotesk (degisken agirlik), menu/etiket IBM Plex Mono.
// --font-display ve --font-grotesk globals.css icinde --font-sans'a eslenir.
// YL-041b: Hanken's faces and the `font-hanken` class are in globals.css, its files in public/brand/fonts;
// FontPreload asks early only for the files the page's language is set in.
const plexMono = IBM_Plex_Mono({
  subsets: ["latin", "latin-ext", "vietnamese"],
  weight: ["400", "500"],
  variable: "--font-mono",
  display: "swap",
  // WEB-008: six preloaded mono files delayed the simulated mobile LCP; the metric-matched
  // "Yula Mono Fallback" face (globals.css) keeps the late swap from shifting layout; the second
  // face keeps Arial for code points Plex Mono lacks (Arabic).
  preload: false,
  adjustFontFallback: false,
  fallback: ["Yula Mono Fallback", "Yula Mono Glyph Fallback", "ui-monospace", "monospace"],
});

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export function generateStaticParams() {
  return routing.locales.map((locale) => ({ locale }));
}


export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "site" });
  return {
    metadataBase: new URL(siteOrigin()),
    title: {
      default: t("title"),
      template: "%s · Yula Lab",
    },
    description: t("description"),
    robots: previewRobots(),
    applicationName: company.name,
    authors: [{ name: company.founder.name }],
    openGraph: {
      type: "website",
      locale: OG_LOCALES[locale as keyof typeof OG_LOCALES],
      siteName: company.name,
      title: t("title"),
      description: t("description"),
      images: [{ url: ogImagePath(locale), width: 1200, height: 630 }],
    },
    twitter: {
      card: "summary_large_image",
      title: t("title"),
      description: t("description"),
      images: [ogImagePath(locale)],
    },
    alternates: {
      canonical: localePath(locale),
      languages: localeAlternates(),
    },
    icons: {
      icon: [{ url: "/icon.svg", type: "image/svg+xml" }],
      apple: [{ url: "/brand/apple-icon.png", type: "image/png", sizes: "180x180" }],
    },
    manifest: "/manifest.webmanifest",
  };
}

export default async function LocaleLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) {
    notFound();
  }
  setRequestLocale(locale);
  const studioOpen = studioEnabled();
  const headerT = await getTranslations({ locale, namespace: "header" });
  const demosT = await getTranslations({ locale, namespace: "labDemos" });
  // Only the client-side subset of the active locale goes to the browser (WEB-180-C), and of that only what
  // every page needs; a section with forms or demos adds its own texts in its layout (YL-041).
  const clientMessages = pickMessages(await getMessages({ locale }), SHELL_MESSAGE_PATHS);
  // W8 build flag (NEXT_PUBLIC_W8_EXPERIENCE, default off; inlined by next.config.mjs).
  // The comparison must stay inline in the condition so the bundler drops the
  // dead import() and the W8 chunk is not built for a flag-off site.
  const SceneHost = process.env.NEXT_PUBLIC_W8_EXPERIENCE === "1"
    ? (await import("@/components/experience/SceneHost")).SceneHost
    : Fragment;
  // YL-079: the question about counting and measuring, only while one of the two is switched on. Inline for the same reason.
  const MeasurementChoice = process.env.NEXT_PUBLIC_ATTRIBUTION_ENABLED === "1" || process.env.NEXT_PUBLIC_FIELD_SPEED_ENABLED === "1"
    ? (await import("@/components/layout/MeasurementChoice")).MeasurementChoice
    : null;

  return (
    <html
      lang={locale}
      dir={locale === "ar" ? "rtl" : "ltr"}
      className={`font-hanken ${plexMono.variable}`}
      suppressHydrationWarning
    >
      <head>
        {locale === DEFAULT_LOCALE ? <SavedLanguage /> : null}
        <FontPreload locale={locale} />
        <meta name="color-scheme" content="light dark" />
        <meta name="theme-color" content={THEME_COLORS.dark} />
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOTSTRAP + fieldSpeedScript() }} />
        <InlineScript name="monoLater" />
        <InlineScript name="pageFiles" word={demosT("retry")} />
      </head>
      <body className="bg-ink-900 text-ink-50 antialiased">
        <StructuredData />
        <NextIntlClientProvider messages={clientMessages}>
          <ThemeProvider>
          {/* The 3D world is created once here, outside the route
              transition, and persists while pages change around it. */}
          <a href="#main-content" className="skip-link">
            {headerT("skipToContent")}
          </a>
          {locale === DEFAULT_LOCALE ? <LanguageLine /> : null}
          {MeasurementChoice ? <MeasurementChoice purposes={activePurposes()} texts={MEASUREMENT_TEXTS[locale]} /> : null}
          <SiteEffects />
          <SceneHost>
            <Header />
            <main id="main-content" tabIndex={-1} className="main-focus-target">
              <PageTransition>{children}</PageTransition>
            </main>
            {/* YL-041: a part of its own for React, see the home page: a tap before React has taken over does not wait for it. */}
            <Activity><Footer studioEnabled={studioOpen} /></Activity>
          </SceneHost>
          </ThemeProvider>
          <LanguagesWithoutScript locale={locale} />
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
