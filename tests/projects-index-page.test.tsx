import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import type { ReactElement } from "react";
import ProjectsIndexPage, { generateMetadata } from "@/app/[locale]/projects/page";
import type { UniverseItem } from "@/components/universe/ProductUniverse";
import { projects } from "@/data/projects";
import { groupProducts } from "@/lib/product-index";
import { company } from "@/data/company";
import { isComingSoon } from "@/lib/store-slots";
import en from "../messages/en.json";
import tr from "../messages/tr.json";

const seen = vi.hoisted(() => ({ items: [] as unknown[], strings: null as unknown }));
const setRequestLocale = vi.hoisted(() => vi.fn());
vi.mock("next-intl/server", () => ({
  setRequestLocale,
  getTranslations: async ({ namespace }: { namespace: string }) => (key: string) => `${namespace}.${key}`,
}));
vi.mock("@/components/common/GlassSheen", () => ({ GlassSheen: () => null }));
vi.mock("@/components/common/StaggerWords", () => ({ StaggerWords: ({ text }: { text: string }) => <span>{text}</span> }));
vi.mock("@/components/universe/ProductUniverse", () => ({
  ProductUniverse: ({ items, strings }: { items: unknown[]; strings: unknown }) => {
    seen.items = items;
    seen.strings = strings;
    return <div data-universe />;
  },
}));

const MESSAGES = { en, tr } as const;
// A wrong or missing translation key in a page body must fail the test, not print a key path.
const failOnIntlError = (error: Error): never => { throw error; };
const render = (element: ReactElement, locale: "en" | "tr") =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]} timeZone="UTC" onError={failOnIntlError}>
      {element}
    </NextIntlClientProvider>,
  );
const open = async (locale: "en" | "tr") => {
  const html = render(await ProjectsIndexPage({ params: Promise.resolve({ locale }) }), locale);
  return { html, items: seen.items as UniverseItem[] };
};

beforeEach(() => {
  seen.items = [];
  seen.strings = null;
});

describe("projects index metadata", () => {
  it("uses the projectsIndex namespace and the Turkish-root canonical rule", async () => {
    const trMeta = await generateMetadata({ params: Promise.resolve({ locale: "tr" }) });
    const es = await generateMetadata({ params: Promise.resolve({ locale: "es-419" }) });
    expect(trMeta.title).toBe("projectsIndex.title");
    expect(trMeta.description).toBe("projectsIndex.intro");
    expect(trMeta.alternates?.canonical).toBe("/projects");
    expect(es.alternates?.canonical).toBe("/es-419/projects");
    expect((es.alternates?.languages as Record<string, string>)["x-default"]).toBe("/projects");
  });
});

describe("projects index page", () => {
  it("pins the request locale and prints the localized heading", async () => {
    setRequestLocale.mockClear();
    const { html } = await open("en");
    expect(setRequestLocale).toHaveBeenCalledExactlyOnceWith("en");
    expect(html).toContain(`<span>${en.projectsIndex.title}</span></h1>`);
    expect(html).toContain('data-universe="true"');
  });

  it("hands the universe every product, featured first, in the shared product order", async () => {
    const { items } = await open("en");
    const groups = groupProducts(projects);
    expect(items.map((i) => i.slug)).toEqual([...groups.featured, ...groups.portfolio].map((p) => p.slug));
    const featured = new Set(groups.featured.map((p) => p.slug));
    for (const item of items) expect(item.group).toBe(featured.has(item.slug) ? "featured" : "portfolio");
  });

  it("offers the notify-me mail only for coming-soon products, in the page language", async () => {
    const { items } = await open("en");
    for (const item of items) {
      const project = projects.find((p) => p.slug === item.slug)!;
      if (isComingSoon(project)) {
        expect(item.access.notify?.label).toBe("Notify me at launch");
        expect(item.access.notify?.href).toContain(`subject=${encodeURIComponent(`${project.name} — Notify me at launch`)}`);
      } else {
        expect(item.access.notify).toBeUndefined();
      }
    }
    expect(items.some((i) => i.access.notify)).toBe(true);
    expect(items.some((i) => !i.access.notify)).toBe(true);

    const turkish = (await open("tr")).items.find((i) => i.access.notify)!;
    expect(turkish.access.notify?.label).toBe("Çıkınca haber ver");
  });

  it("points every contact link at a mailto of the registered address (an own-address branch cannot be told apart while the data matches)", async () => {
    const { items } = await open("en");
    for (const item of items) {
      const project = projects.find((p) => p.slug === item.slug)!;
      expect(item.access.contact.href).toBe(`mailto:${project.contactEmail ?? company.contact.email}`);
    }
  });

  it("labels store links with the store name and passes the panel strings through", async () => {
    const { items } = await open("en");
    const stores = items.flatMap((i) => i.access.stores);
    for (const s of stores) expect(s.label).toBe(s.kind === "appstore" ? "App Store" : "Google Play");
    expect(seen.strings).toMatchObject({
      supportUrl: "/support",
      support: en.footer.navSupport,
      privacy: en.footer.navPrivacy,
      statusLink: en.projectsIndex.panelStatusLink,
      screenEmpty: en.projectsIndex.panelScreenEmpty,
    });
  });

  it("labels the primary action of a product with a public link using its own catalogue text", async () => {
    const { items } = await open("en");
    const withPrimary = items.filter((i) => i.access.primary);
    expect(withPrimary.length).toBeGreaterThan(0);
    for (const item of withPrimary) {
      const copy = (en.product as unknown as Record<string, { ctaPrimary: string; ctaSecondary: string }>)[item.slug];
      expect(item.access.primary?.label).toBe(copy.ctaPrimary);
      expect(item.access.contact.label).toBe(copy.ctaSecondary);
    }
  });

  it("uses the localized tagline per language", async () => {
    const english = (await open("en")).items[0];
    const first = projects.find((p) => p.slug === english.slug)!;
    expect(english.tagline).toBe(first.tagline.en);
    expect((await open("tr")).items[0].tagline).toBe(first.tagline.tr);
    expect(first.tagline.en).not.toBe(first.tagline.tr);
  });
});
