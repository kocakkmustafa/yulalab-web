import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const flags = vi.hoisted(() => ({ studio: false }));

vi.mock("next/font/google", () => ({
  IBM_Plex_Mono: () => ({ variable: "font-mono-var" }),
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("next-intl", () => ({
  hasLocale: (locales: readonly string[], l: string) => locales.includes(l),
  NextIntlClientProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("next-intl/server", () => ({
  setRequestLocale: vi.fn(),
  getMessages: async () => ({}),
  getTranslations: async ({ namespace }: { namespace: string }) => (key: string) => `${namespace}.${key}`,
}));
vi.mock("@/server/studio-surface", () => ({ studioEnabled: () => flags.studio }));
vi.mock("@/components/theme/ThemeProvider", () => ({ ThemeProvider: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock("@/components/layout/PageTransition", () => ({ PageTransition: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock("@/i18n/navigation", () => ({ usePathname: () => "/terms" }));
vi.mock("@/components/layout/Header", () => ({ Header: () => <header data-stub="header" /> }));
vi.mock("@/components/layout/Footer", () => ({
  Footer: ({ studioEnabled }: { studioEnabled: boolean }) => <footer data-stub="footer" data-studio={String(studioEnabled)} />,
}));
vi.mock("@/components/layout/SiteEffects", () => ({ SiteEffects: () => null }));
vi.mock("@/components/common/StructuredData", () => ({ StructuredData: () => null }));

import LocaleLayout, { generateMetadata, generateStaticParams } from "@/app/[locale]/layout";
import { LINE_SCRIPT, SAVED_LANGUAGE_SCRIPT, READ_HERE } from "@/i18n/language-line";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { routing } from "@/i18n/routing";
import { PAGE_FILES_SCRIPT } from "@/lib/page-files";
import { THEME_BOOTSTRAP } from "@/lib/theme";
import { MONO_LATER_SCRIPT } from "@/lib/mono-later";
import { SECTION_AT_ONCE_SCRIPT } from "@/lib/section-at-once";

const render = async (locale: string, studio = false) => {
  flags.studio = studio;
  const tree = await LocaleLayout({ children: <p>page body</p>, params: Promise.resolve({ locale }) });
  return renderToStaticMarkup(tree);
};

beforeEach(() => {
  flags.studio = false;
});

describe("locale layout", () => {
  it("rejects an unknown locale with notFound", async () => {
    await expect(render("zz")).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("renders lang, ltr direction, skip link, main landmark and the page body", async () => {
    const html = await render("en");
    expect(html).toContain('lang="en"');
    expect(html).toContain('dir="ltr"');
    expect(html).toContain('href="#main-content"');
    expect(html).toContain("header.skipToContent");
    expect(html).toMatch(/<main id="main-content"[^>]*><p>page body<\/p><\/main>/);
    expect(html).toContain("font-hanken font-mono-var");
  });

  it("uses rtl for Arabic only", async () => {
    expect(await render("ar")).toContain('dir="rtl"');
    expect(await render("tr")).toContain('dir="ltr"');
  });

  it("passes the studio flag to the footer", async () => {
    expect(await render("en", true)).toContain('data-studio="true"');
    expect(await render("en", false)).toContain('data-studio="false"');
  });

  it("adds nothing to the page while the speed measurement is off, and one inline script when it is on (YL-103)", async () => {
    vi.stubEnv("YULA_BUILD_SHA", "a1".repeat(20));
    const headScripts = async () => [...(await render("de")).split("</head>")[0]!.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    const usual = [THEME_BOOTSTRAP, SECTION_AT_ONCE_SCRIPT + MONO_LATER_SCRIPT, PAGE_FILES_SCRIPT];
    for (const value of [undefined, "", "0", "true"]) {
      vi.stubEnv("NEXT_PUBLIC_FIELD_SPEED_ENABLED", value);
      expect(await headScripts()).toEqual(usual);
    }
    vi.stubEnv("NEXT_PUBLIC_FIELD_SPEED_ENABLED", "1");
    const [theme, speed, ...others] = await headScripts();
    expect(speed).toContain("/api/field-speed");
    expect([theme, ...others]).toEqual(usual);
    vi.unstubAllEnvs();
  });

  it("brings the saved choice first in the head and the line after the skip link, on the English page only (YL-LANG)", async () => {
    const html = await render("en");
    expect(/<script[^>]*>([\s\S]*?)<\/script>/.exec(html)?.[1]).toBe(SAVED_LANGUAGE_SCRIPT);
    expect(html).toContain(`<script>${THEME_BOOTSTRAP}</script>`);
    expect(html).toMatch(/header\.skipToContent<\/a><nav id="read-here" hidden=""/);
    expect(html.split(SAVED_LANGUAGE_SCRIPT)).toHaveLength(2);
    // The texts of the line are not in the page: they come from a file of their own, only when they may be needed.
    expect(html).not.toContain(LINE_SCRIPT);
    expect(html).not.toContain(READ_HERE.de);
    expect(html).toMatch(/<noscript><nav aria-label="Languages"/);
    for (const locale of ["tr", "ar"]) expect(await render(locale)).not.toMatch(/read-here|NEXT_LOCALE/);
  });

  it("without script English leads to every other language, and every other language back to English (YL-LANG)", async () => {
    const links = async (locale: string) => {
      const [, plain] = /<noscript>([\s\S]*?)<\/noscript>/.exec(await render(locale))!;
      return [...plain.matchAll(/ href="([^"]*)" hrefLang="([^"]*)"/g)].map((m) => [m[1], m[2]]);
    };
    expect(await links("en")).toEqual(SUPPORTED_LOCALES.filter((l) => l !== "en").map((l) => [`/${l}/terms`, l]));
    for (const locale of ["tr", "ar"]) expect(await links(locale)).toEqual([["/terms", "en"]]);
  });

  it("goes to a #name at once and holds the mono typeface back, in a script of its own in the head, before anything of the page (YL-041)", async () => {
    const html = await render("ar");
    expect(html.split(MONO_LATER_SCRIPT)).toHaveLength(2);
    expect(html.slice(0, html.indexOf("</head>"))).toContain(`<script>${SECTION_AT_ONCE_SCRIPT}${MONO_LATER_SCRIPT}</script>`);
  });

  it("leaves the page as it was while both switches are off, and brings the choice with either of them (YL-079)", async () => {
    const off = await render("de");
    expect(off).toContain('header.skipToContent</a><header data-stub="header"></header>');
    for (const value of ["", "0", "true"]) {
      vi.stubEnv("NEXT_PUBLIC_ATTRIBUTION_ENABLED", value);
      vi.stubEnv("NEXT_PUBLIC_FIELD_SPEED_ENABLED", value);
      expect(await render("de")).toBe(off);
    }
    for (const [visits, speed] of [["1", "0"], ["0", "1"], ["1", "1"]]) {
      vi.stubEnv("NEXT_PUBLIC_ATTRIBUTION_ENABLED", visits);
      vi.stubEnv("NEXT_PUBLIC_FIELD_SPEED_ENABLED", speed);
      const on = await render("de");
      // Only the empty place for the spoken answer: the question itself waits for the browser.
      expect(on).toContain('header.skipToContent</a><p role="status" class="sr-only"></p><header');
      expect(on).not.toContain("<section");
    }
    vi.unstubAllEnvs();
  });

  it("generates one static param per locale", () => {
    expect(generateStaticParams()).toEqual(routing.locales.map((locale) => ({ locale })));
  });

  it("metadata: English is canonical at the root, other locales are prefixed, and titles come from messages", async () => {
    const tr = await generateMetadata({ params: Promise.resolve({ locale: "tr" }) });
    const en = await generateMetadata({ params: Promise.resolve({ locale: "en" }) });
    expect(tr.alternates?.canonical).toBe("/tr");
    expect(en.alternates?.canonical).toBe("/");
    expect(en.title).toEqual({ default: "site.title", template: "%s · Yula Lab" });
    expect(en.description).toBe("site.description");
    expect(en.manifest).toBe("/manifest.webmanifest");
  });
});
