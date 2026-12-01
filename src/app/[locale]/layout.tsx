import type { Metadata, Viewport } from "next";
import { notFound } from "next/navigation";
import { NextIntlClientProvider, hasLocale } from "next-intl";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { Hanken_Grotesk, IBM_Plex_Mono } from "next/font/google";
import "../globals.css";
import { Analytics } from "@vercel/analytics/react";
import { MotionConfig } from "framer-motion";
import { Header } from "@/components/layout/Header";
import { Footer } from "@/components/layout/Footer";
import { PageTransition } from "@/components/layout/PageTransition";
import { SiteEffects } from "@/components/layout/SiteEffects";
import { SceneHost } from "@/components/experience/SceneHost";
import { JsonLd } from "@/components/common/JsonLd";
import { routing } from "@/i18n/routing";
import { localeAlternates, OG_LOCALES } from "@/i18n/locales";
import { ogImagePath } from "@/app/opengraph-image/paths";
import { siteOrigin } from "@/lib/site-origin";
import { company } from "@/data/company";
import { studioEnabled } from "@/server/studio-surface";
import { ThemeProvider } from "@/components/theme/ThemeProvider";
import { THEME_BOOTSTRAP, THEME_COLORS } from "@/lib/theme";

// W1: tek govde+baslik ailesi Hanken Grotesk (degisken agirlik), menu/etiket IBM Plex Mono.
// --font-display ve --font-grotesk globals.css icinde --font-sans'a eslenir.
const hanken = Hanken_Grotesk({
  subsets: ["latin", "latin-ext", "vietnamese"],
  variable: "--font-sans",
  display: "swap",
});

const plexMono = IBM_Plex_Mono({
  subsets: ["latin", "latin-ext", "vietnamese"],
  weight: ["400", "500"],
  variable: "--font-mono",
  display: "swap",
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
      canonical: locale === "tr" ? "/" : `/${locale}`,
      languages: localeAlternates(),
    },
    icons: {
      icon: [{ url: "/icon.svg", type: "image/svg+xml" }],
      apple: [{ url: "/apple-icon.svg", type: "image/svg+xml" }],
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

  return (
    <html
      lang={locale}
      dir={locale === "ar" ? "rtl" : "ltr"}
      className={`${hanken.variable} ${plexMono.variable}`}
      suppressHydrationWarning
    >
      <head>
        <meta name="color-scheme" content="light dark" />
        <meta name="theme-color" content={THEME_COLORS.dark} />
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOTSTRAP }} />
      </head>
      <body className="bg-ink-900 text-ink-50 antialiased">
        <JsonLd />
        <NextIntlClientProvider>
          <ThemeProvider>
          {/* reducedMotion="user" makes every Framer Motion animation on the
              site (LandingHero, ProductShot, FeatureCard, ProjectCard, page
              transitions) respect prefers-reduced-motion automatically —
              transform/scale animations resolve instantly, opacity still
              cross-fades. The CSS-only .reveal/.word system has its own
              @media (prefers-reduced-motion) rule in globals.css; this is
              the Framer Motion half of the same promise. */}
          <MotionConfig reducedMotion="user">
            {/* The 3D world is created once here, outside the route
                transition, and persists while pages change around it. */}
            <a href="#main-content" className="skip-link">
              {headerT("skipToContent")}
            </a>
            <SiteEffects />
            <SceneHost>
              <Header />
              <main id="main-content" tabIndex={-1} className="main-focus-target">
                <PageTransition>{children}</PageTransition>
              </main>
              <Footer studioEnabled={studioOpen} />
            </SceneHost>
          </MotionConfig>
          </ThemeProvider>
        </NextIntlClientProvider>
        {process.env.VERCEL === "1" ? <Analytics /> : null}
      </body>
    </html>
  );
}
