import { beforeEach, describe, expect, it, vi } from "vitest";
import ProjectPage, { generateMetadata, generateStaticParams } from "@/app/[locale]/projects/[slug]/page";
import { getProjectSlugs, getProjectBySlug } from "@/data/projects";
import { metaDescription } from "@/data/seo-meta";
import { localeAlternates } from "@/i18n/locales";
import { routing } from "@/i18n/routing";
import { localized } from "@/lib/localized";
import { notFoundMetadata } from "@/lib/not-found-metadata";

const setRequestLocale = vi.hoisted(() => vi.fn());
vi.mock("next-intl/server", () => ({ setRequestLocale }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("@/components/projects/ProductPage", () => ({ ProductPage: () => null }));

const params = (locale: string, slug: string) => Promise.resolve({ locale, slug });
const slug = getProjectSlugs()[0];
const project = getProjectBySlug(slug)!;

beforeEach(() => setRequestLocale.mockClear());

describe("product page route", () => {
  it("prerenders every product in every locale", async () => {
    const all = await generateStaticParams();
    expect(all).toHaveLength(getProjectSlugs().length * routing.locales.length);
    expect(all).toContainEqual({ locale: "tr", slug });
    expect(all).toContainEqual({ locale: routing.locales[routing.locales.length - 1], slug });
  });

  it("builds canonical, social image and localized texts from the product", async () => {
    const tr = await generateMetadata({ params: params("tr", slug) });
    const en = await generateMetadata({ params: params("en", slug) });
    expect(tr.title).toBe(project.name);
    expect(tr.alternates?.canonical).toBe(`/tr/projects/${slug}`);
    expect(en.alternates?.canonical).toBe(`/projects/${slug}`);
    expect(en.openGraph?.title).toBe(`${project.name} — ${localized(project.tagline, "en")}`);
    expect(en.openGraph?.description).toBe(localized(project.description, "en"));
    expect(en.openGraph?.images).toEqual([{ url: `/og/projects/${slug}.png`, width: 1200, height: 630 }]);
    expect(en.twitter).toMatchObject({
      card: "summary_large_image",
      title: `${project.name} — ${localized(project.tagline, "en")}`,
      description: localized(project.description, "en"),
      images: [`/og/projects/${slug}.png`],
    });
    expect(en.description).toBe(
      metaDescription(localized(project.description, "en"), [
        localized(project.short, "en"),
        localized(project.tagline, "en"),
      ]),
    );
    expect(en.alternates?.languages).toEqual(localeAlternates(`/projects/${slug}`));
  });

  it("answers the not-found metadata for an unknown product", async () => {
    const meta = await generateMetadata({ params: params("en", "no-such-product") });
    expect(meta).toEqual(notFoundMetadata("en"));
  });

  it("renders the product page for a known slug and pins the locale", async () => {
    const element = await ProjectPage({ params: params("en", slug) });
    expect(setRequestLocale).toHaveBeenCalledExactlyOnceWith("en");
    expect((element as { props: { project: unknown } }).props.project).toBe(project);
  });

  it("raises not-found for an unknown slug", async () => {
    await expect(ProjectPage({ params: params("en", "no-such-product") })).rejects.toThrow("NEXT_NOT_FOUND");
  });
});
