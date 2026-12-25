import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import type { ReactElement } from "react";
import ManifestoPage, { generateMetadata } from "@/app/[locale]/manifesto/page";
import { company } from "@/data/company";
import { localized } from "@/lib/localized";
import en from "../messages/en.json";
import tr from "../messages/tr.json";

const setRequestLocale = vi.hoisted(() => vi.fn());
vi.mock("next-intl/server", () => ({
  setRequestLocale,
  getTranslations: async ({ namespace }: { namespace: string }) => (key: string) => `${namespace}.${key}`,
}));
vi.mock("@/i18n/navigation", () => ({ Link: "a" }));
vi.mock("@/components/common/GlassSheen", () => ({ GlassSheen: () => null }));
vi.mock("@/components/common/StaggerWords", () => ({ StaggerWords: ({ text }: { text: string }) => <span>{text}</span> }));
vi.mock("@/components/manifesto/ValueCard", () => ({
  ValueCard: ({ index, title }: { index: number; title: string }) => <li data-value-index={index}>{title}</li>,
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
const escaped = (value: string) => renderToStaticMarkup(<>{value}</>);

describe("manifesto page metadata", () => {
  it("keeps the English root address and prefixes every other locale", async () => {
    const trMeta = await generateMetadata({ params: Promise.resolve({ locale: "tr" }) });
    const deMeta = await generateMetadata({ params: Promise.resolve({ locale: "de" }) });
    const enMeta = await generateMetadata({ params: Promise.resolve({ locale: "en" }) });
    expect(enMeta.alternates?.canonical).toBe("/manifesto");
    expect(trMeta.alternates?.canonical).toBe("/tr/manifesto");
    expect(deMeta.alternates?.canonical).toBe("/de/manifesto");
  });

  it("takes title and description from the manifesto namespace and lists every language", async () => {
    const meta = await generateMetadata({ params: Promise.resolve({ locale: "en" }) });
    expect(meta.title).toBe("manifesto.title");
    expect(meta.description).toBe("manifesto.intro");
    const languages = meta.alternates?.languages as Record<string, string>;
    expect(languages.tr).toBe("/tr/manifesto");
    expect(languages.en).toBe("/manifesto");
    expect(languages["x-default"]).toBe("/manifesto");
  });
});

describe("manifesto page body", () => {
  it("pins the request locale before it renders", async () => {
    setRequestLocale.mockClear();
    await ManifestoPage({ params: Promise.resolve({ locale: "en" }) });
    expect(setRequestLocale).toHaveBeenCalledExactlyOnceWith("en");
  });

  it("prints the English vision, mission and founder from company data", async () => {
    const html = render(await ManifestoPage({ params: Promise.resolve({ locale: "en" }) }), "en");
    expect(html).toContain(escaped(company.vision.en));
    expect(html).toContain(escaped(company.mission.en));
    expect(html).toContain(escaped(company.founder.name));
    expect(html).toContain(escaped(company.founder.role.en));
    expect(html).not.toContain(escaped(company.vision.tr));
  });

  it("switches to the Turkish copy and links the contact page (the mocked Link passes the href through)", async () => {
    const html = render(await ManifestoPage({ params: Promise.resolve({ locale: "tr" }) }), "tr");
    expect(html).toContain(escaped(company.vision.tr));
    expect(html).toContain(escaped(localized(company.founder.role, "tr")));
    expect(html).toContain('href="/contact"');
    expect(html).toContain(escaped(tr.common.getInTouch));
  });

  it("renders one value card per company value, in order", async () => {
    const html = render(await ManifestoPage({ params: Promise.resolve({ locale: "en" }) }), "en");
    const indices = [...html.matchAll(/data-value-index="(\d+)"/g)].map((m) => Number(m[1]));
    expect(indices).toEqual(company.values.map((_, i) => i));
    for (const value of company.values) expect(html).toContain(escaped(value.title.en));
  });
});
