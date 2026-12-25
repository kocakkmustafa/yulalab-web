import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { Metadata } from "next";
import { createTranslator } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { articleNotes } from "@/data/notes";
import { getProjectBySlug, projects } from "@/data/projects";
import { OG_LOCALES, SUPPORTED_LOCALES, type Locale } from "@/i18n/locales";
import { localized } from "@/lib/localized";

// YL-038b: what a shared link shows. Every page has its own title and text there, not those of the home page, in every
// language, and the fields Next drops when a page replaces the card of the layout (type, language, site name) are back.
const messagesOf = (locale: string) => JSON.parse(readFileSync(path.resolve(__dirname, `../messages/${locale}.json`), "utf8"));
vi.mock("next-intl/server", () => ({
  setRequestLocale: vi.fn(),
  getTranslations: async ({ locale, namespace }: { locale: string; namespace: string }) => createTranslator({ locale, namespace, messages: messagesOf(locale) }),
}));
vi.mock("@/i18n/navigation", () => ({ Link: () => null, redirect: vi.fn(), usePathname: vi.fn(), useRouter: vi.fn(), getPathname: vi.fn() }));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("NEXT_NOT_FOUND"); }, useRouter: vi.fn(), usePathname: vi.fn() }));
vi.mock("next/font/google", () => {
  const font = () => ({ variable: "", className: "" });
  return { Hanken_Grotesk: font, IBM_Plex_Mono: font };
});
vi.setConfig({ testTimeout: 60_000 }); // the first import of a page takes its time; nothing here measures time

const DIR = path.resolve(__dirname, "../src/app/[locale]");
// The home page has the card of the layout; the prototype is closed to visitors; an unknown address says "not found".
const FILES = readdirSync(DIR, { recursive: true }).map(String).filter((f) => /\/page\.tsx$/.test(f) && !/^prototype\/|^\[\.\.\.rest\]/.test(f)).sort();
/** YL-091: made ready while building for every address of no page; what it says is what `[...rest]` says. */
const UNKNOWN = "page-not-found/page.tsx";
type Page = { generateMetadata?: (a: { params: Promise<{ locale: string; slug: string }> }) => Promise<Metadata> };
const slugsOf = (file: string) => (file.startsWith("projects/[slug]") ? projects.map((p) => p.slug) : file.startsWith("notes/[slug]") ? articleNotes.map((n) => n.slug) : [""]);
const cases = FILES.flatMap((file) => slugsOf(file).map((slug) => ({ file, slug, page: `/${file.replace("/page.tsx", "").replace("[slug]", slug)}` })));

async function metadataOf(file: string, slug: string, locale: Locale) {
  const { generateMetadata } = (await import(path.join(DIR, file))) as Page;
  expect(generateMetadata, `${file} has no title of its own`).toBeTypeOf("function");
  return generateMetadata!({ params: Promise.resolve({ locale, slug }) });
}

beforeEach(() => vi.stubEnv("NEXT_PUBLIC_PRESS_PAGE_ENABLED", "1"));
afterEach(() => vi.unstubAllEnvs());

describe("the card of a shared link", () => {
  it("goes over every page file", () => {
    expect(FILES.length).toBeGreaterThan(20);
    expect(cases.length).toBe(FILES.length - 2 + projects.length + articleNotes.length);
    expect(existsSync(path.join(DIR, "page.tsx"))).toBe(true);
  });

  it.each(cases)("$page: its own title and text in 14 languages", async ({ file, slug }) => {
    for (const locale of SUPPORTED_LOCALES) {
      const meta = await metadataOf(file, slug, locale);
      const project = file.startsWith("projects/[slug]") ? getProjectBySlug(slug) : undefined;
      const title = project ? `${project.name} — ${localized(project.tagline, locale)}` : meta.title;
      const description = project ? localized(project.description, locale) : meta.description;
      const image = project ? `/og/projects/${slug}.png` : `/opengraph-image/${locale}.png`;
      expect(String(title).length, locale).toBeGreaterThan(1);
      expect(String(description).length, locale).toBeGreaterThan(9);
      if (file === UNKNOWN) {
        // The not-found page itself: a page of no address names the home page and shows the site's card, as `[...rest]` does.
        const home = `https://yulalab.com${locale === "tr" ? "/" : `/${locale}`}`;
        const card = "https://yulalab.com/opengraph-image/tr.png";
        expect(meta, locale).toEqual(await metadataOf("[...rest]/page.tsx", slug, locale));
        expect(meta.openGraph, locale).toEqual({ type: "website", locale: OG_LOCALES[locale], url: home, siteName: "Yula Lab", title, description, images: [{ url: card, width: 1200, height: 630, alt: "Yula Lab — product lab" }] });
        expect(meta.twitter, locale).toEqual({ card: "summary_large_image", title, description, images: [card] });
        expect(meta.robots, locale).toEqual({ index: false, follow: false });
        continue;
      }
      expect(meta.openGraph, locale).toEqual({ type: "website", locale: OG_LOCALES[locale], siteName: "Yula Lab", title, description, images: [{ url: image, width: 1200, height: 630 }] });
      expect(meta.twitter, locale).toEqual({ card: "summary_large_image", title, description, images: [image] });
    }
  });

  it("no two pages look alike, none looks like the home page, and no language shows the text of another", async () => {
    const seen = new Map<string, string>();
    for (const { file, slug, page } of cases) {
      for (const locale of SUPPORTED_LOCALES) {
        const { site } = messagesOf(locale);
        const { title, description } = (await metadataOf(file, slug, locale)).openGraph as { title: string; description: string };
        expect([title, description], page).not.toContain(site.title);
        expect(description, page).not.toBe(site.description);
        const key = `${title}\n${description}`;
        expect(seen.get(key), `${locale} ${page}`).toBeUndefined();
        seen.set(key, `${locale} ${page}`);
      }
    }
  });

  it("the home page keeps the title and text of the site", async () => {
    const { generateMetadata } = await import("@/app/[locale]/layout");
    for (const locale of SUPPORTED_LOCALES) {
      const { site } = messagesOf(locale);
      const meta = await generateMetadata({ params: Promise.resolve({ locale }) });
      expect(meta.openGraph).toEqual({ type: "website", locale: OG_LOCALES[locale], siteName: "Yula Lab", title: site.title, description: site.description, images: [{ url: `/opengraph-image/${locale}.png`, width: 1200, height: 630 }] });
      expect(meta.twitter).toEqual({ card: "summary_large_image", title: site.title, description: site.description, images: [`/opengraph-image/${locale}.png`] });
    }
  });
});
