// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isClaimPresentable } from "@/lib/public-registry";
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import LandingPage from "@/app/[locale]/page";
import { generateMetadata } from "@/app/[locale]/projects/[slug]/page";
import { ProofCard } from "@/components/common/ProofCard";
import type { ExperienceCopy, ExperienceProduct } from "@/components/experience/types";
import { projects } from "@/data/projects";
import { metaDescription } from "@/data/seo-meta";
import { publicRegistry } from "@/data/public-registry";
import { company } from "@/data/company";
import { SUPPORTED_LOCALES, localePath } from "@/i18n/locales";
import { keepDates } from "@/lib/locale-format";

// Distinguishable values test the actual consumers' language selection.
// These markers are not translation, browser, or native-speaker acceptance.
vi.mock("@/lib/localized", () => ({
  localized: (value: { tr: string; en: string }, locale: string) => `${locale}::${value.en}`,
  text: (locale: string, _tr: string, en: string, values?: Record<string, string | number>) =>
    `${locale}::${en}`.replace(/\{([^{}]+)\}/g, (token, key: string) =>
      values && key in values ? String(values[key]) : token),
}));
vi.mock("next-intl/server", () => ({
  setRequestLocale: vi.fn(),
  getTranslations: async ({ locale }: { locale: string }) => (key: string) => `${locale}:${key}`,
}));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("not found"); } }));
vi.mock("@/components/experience/YulaExperience", () => ({ YulaExperience: () => null }));
vi.mock("@/components/projects/ProductPage", () => ({ ProductPage: () => null }));

// Fixed clock (SEC-WEB-01): no test here may depend on the real date.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-14T12:00:00+03:00"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const claim = {
  id: "locale-contract", statementTr: "Kaynak iddia", statementEn: "Claim source",
  evidenceKind: "source-code-verified" as const,
  source: "ventures/source/record.ts", scopeTr: "Dar kapsam", scopeEn: "Narrow scope",
  owner: "fixture", verifiedAt: "2026-01-01", expiresAt: "2026-02-01",
};

describe.each(SUPPORTED_LOCALES)("content consumers in %s", (locale) => {
  it("joins all homepage products and provenance using the selected locale", async () => {
    const result = await LandingPage({ params: Promise.resolve({ locale }) });
    // The opening stands in a part of its own for React (Activity), so its element is that part's child.
    type Part = ReactElement<{ copy?: ExperienceCopy; children?: Part }>;
    const parts = (result as ReactElement<{ children: Part[] }>).props.children.map((part) => part.props.children ?? part);
    const { products, copy } = parts.find((part) => part.props.copy)!.props as unknown as { products: ExperienceProduct[]; copy: ExperienceCopy };
    expect(copy.locale).toBe(locale);
    expect(products).toHaveLength(projects.length);
    for (const product of products) {
      const source = projects.find((p) => p.slug === product.slug)!;
      const record = publicRegistry.find((item) => item.slug === source.slug)!;
      expect(product.category).toBe(`${locale}::${source.category.en}`);
      expect(product.tagline).toBe(`${locale}::${source.tagline.en}`);
      expect(product.short).toBe(`${locale}::${source.short.en}`);
      expect(product.href).toBe(localePath(locale, `/projects/${source.slug}`));
      for (const [claimIndex, item] of product.claims.entries()) {
        const live = isClaimPresentable(record.claims[claimIndex], new Date());
        expect(Boolean(item.withheld)).toBe(!live);
        expect(item.statement).toBe(live ? keepDates(`${locale}::${record.claims[claimIndex].statementEn}`, locale) : "");
        expect(item.scope).toBe(live ? keepDates(`${locale}::${record.claims[claimIndex].scopeEn}`, locale) : "");
        // Only a public address goes to the browser; a path inside our own code does not.
        const { source: origin } = record.claims[claimIndex];
        expect(item.source).toBe(live && /^https?:\/\//.test(origin) ? origin : "");
        expect(item.verifiedAt).toBe(record.claims[claimIndex].verifiedAt);
      }
      for (const [shotIndex, shot] of product.screenshots.entries()) {
        expect(shot.alt).toBe(`${locale}::${record.screenshots[shotIndex].altEn}`);
      }
    }
    expect(copy.mission.body).toBe(`${locale}::${company.mission.en}`);
    expect(copy.vision.body).toBe(`${locale}::${company.vision.en}`);
    expect(copy.values.items.map((item) => item.title)).toEqual(company.values.map((value) => `${locale}::${value.title.en}`));
  });

  it("publishes selected-locale project metadata and all approved alternates", async () => {
    const project = projects.find((item) => item.slug === "lifeos")!;
    const metadata = await generateMetadata({ params: Promise.resolve({ locale, slug: project.slug }) });
    // WEB-025: the meta description is built from the localized description (120–160 characters).
    expect(metadata.description).toBe(
      metaDescription(`${locale}::${project.description.en}`, [`${locale}::${project.short.en}`, `${locale}::${project.tagline.en}`]),
    );
    expect(metadata.openGraph?.description).toBe(`${locale}::${project.description.en}`);
    expect(metadata.alternates?.canonical).toBe(localePath(locale, `/projects/${project.slug}`));
    // WEB-090: every in-page hreflang map also carries x-default (the default locale's URL).
    expect(Object.keys(metadata.alternates?.languages ?? {})).toEqual([...SUPPORTED_LOCALES, "x-default"]);
    expect((metadata.alternates?.languages as Record<string, string>)["x-default"]).toBe(`/projects/${project.slug}`);
  });

  it("renders translated claim/source labels and preserves source IDs and dates", () => {
    render(<ProofCard presented={{ kind: "lapsed", claim, expiredOn: "2026-02-02" }} locale={locale} />);
    // SEC-WEB-01: a lapsed claim keeps its dated marker but not its prose.
    expect(screen.queryByText(`${locale}::Claim source`)).toBeNull();
    expect(screen.queryByText(`${locale}::Narrow scope`)).toBeNull();
    expect(screen.getByText(`${locale}::verified in source code`)).toBeTruthy();
    expect(screen.getByText(keepDates(`${locale}::needs re-verification — window closed 2026-02-02`, locale))).toBeTruthy();
    expect(document.body.textContent).not.toContain("ventures/source/record.ts");
    expect(screen.queryByRole("link")).toBeNull();
  });
});

it("rejects an unsupported homepage locale before rendering", async () => {
  await expect(LandingPage({ params: Promise.resolve({ locale: "xx" }) })).rejects.toThrow("not found");
});
