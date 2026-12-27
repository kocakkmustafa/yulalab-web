// @vitest-environment jsdom
import { createElement, type AnchorHTMLAttributes, type ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createTranslator, NextIntlClientProvider } from "next-intl";
import LandingPage from "@/app/[locale]/page";
import { StaticExperience } from "@/components/experience/StaticExperience";
import { ExperienceHeader, ProofLedger } from "@/components/experience/ExperienceOverlay";
import { ThemeProvider } from "@/components/theme/ThemeProvider";
import type { ExperienceCopy, ExperienceProduct } from "@/components/experience/types";
import { localePath, SUPPORTED_LOCALES, type Locale } from "@/i18n/locales";
import { text } from "@/lib/localized";
import { publicRegistry } from "@/data/public-registry";
import tr from "../messages/tr.json";
import en from "../messages/en.json";
import es from "../messages/es-419.json";
import pt from "../messages/pt-BR.json";
import de from "../messages/de.json";
import fr from "../messages/fr.json";
import ja from "../messages/ja.json";
import ar from "../messages/ar.json";
import itMessages from "../messages/it.json";
import ko from "../messages/ko.json";
import id from "../messages/id.json";
import pl from "../messages/pl.json";
import hi from "../messages/hi.json";
import zhHans from "../messages/zh-Hans.json";

const catalogues = { tr, en, "es-419": es, "pt-BR": pt, de, fr, ja, ar, it: itMessages, ko, id, pl, hi, "zh-Hans": zhHans };
const navigation = vi.hoisted(() => ({ locale: "fr" as Locale, replace: vi.fn() }));
type AnchorProps = AnchorHTMLAttributes<HTMLAnchorElement> & { href: string };
vi.mock("next/link", () => ({ default: ({ href, children, ...props }: AnchorProps) => createElement("a", { ...props, href }, children) }));
vi.mock("@/i18n/navigation", () => ({
  usePathname: () => "/",
  useRouter: () => ({ replace: navigation.replace }),
  Link: ({ href, children, ...props }: AnchorProps) => createElement("a", { ...props, href: localePath(navigation.locale, href) }, children),
}));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("not found"); } }));
vi.mock("next-intl/server", () => ({
  setRequestLocale: vi.fn(),
  getTranslations: async ({ locale, namespace = "experience" }: { locale: Locale; namespace?: string }) =>
    createTranslator({ locale, messages: catalogues[locale], namespace } as Parameters<typeof createTranslator>[0]),
}));
vi.mock("@/components/experience/YulaExperience", () => ({ YulaExperience: () => null }));
vi.mock("@/lib/analytics/client", () => ({ track: vi.fn() }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-14T12:00:00+03:00"));
});
afterEach(() => { cleanup(); navigation.replace.mockReset(); vi.useRealTimers(); });

async function load(locale: Locale) {
  navigation.locale = locale;
  const page = await LandingPage({ params: Promise.resolve({ locale }) });
  // The page is a fragment: the journey first, then the seven-scene block.
  // The opening stands in a part of its own for React (Activity), so its element is that part's child.
  type Part = ReactElement<{ copy?: ExperienceCopy; children?: Part }>;
  const parts = (page as ReactElement<{ children: Part[] }>).props.children.map((part) => part.props.children ?? part);
  return parts.find((part) => part.props.copy)!.props as unknown as { copy: ExperienceCopy; products: ExperienceProduct[] };
}
function provider(locale: Locale, children: ReactElement) {
  return <NextIntlClientProvider locale={locale} messages={catalogues[locale]} timeZone="UTC"><ThemeProvider>{children}</ThemeProvider></NextIntlClientProvider>;
}

// Actual catalogues/helper and rendered components, with router/server lookup
// adapters only. jsdom does not establish layout, RTL visual, WebGL or device acceptance.
describe.each(["fr", "ja", "ar"] as const)("experience catalogue integration in %s", (locale) => {
  it("keeps the static consulting CTA in the selected language and translates product data", async () => {
    const { copy, products } = await load(locale);
    const { container } = render(provider(locale, <StaticExperience copy={copy} products={products} soundEnabled={false} onSoundToggle={vi.fn()} />));
    expect(container.querySelector("#experience-hero a")?.getAttribute("href")).toBe(localePath(locale, "/consulting"));
    const braavolabs = products.find((p) => p.slug === "braavolabs")!;
    expect(container.querySelector("#experience-product-braavolabs")?.textContent).toContain(braavolabs.category);
    expect(braavolabs.category).not.toBe("Autonomous AI Company OS");
    expect(braavolabs.short).not.toBe("An autonomous AI company OS for small teams. Primitives, agent networks and transparent cost — one panel.");
    // Home introduces products by app icon (founder decision 2026-10-31).
    // Served as an optimized rendition, never the 1-1.6 MB store master.
    const icon = new URL(container.querySelector("#experience-product-lifeos img")?.getAttribute("src") ?? "", "http://x");
    expect(icon.pathname).toBe("/_next/image");
    expect(icon.searchParams.get("url")).toBe("/projects/lifeos/icon.png");
  });

  it("exposes all fourteen native language choices and keeps section navigation", async () => {
    const { copy } = await load(locale);
    window.history.replaceState(null, "", `/${locale}?token=private#experience-proof`);
    const onSoundToggle = vi.fn();
    render(provider(locale, <ExperienceHeader copy={copy} soundEnabled={false} onSoundToggle={onSoundToggle} />));
    const selector = screen.getByRole("combobox", { name: catalogues[locale].header.language });
    expect((selector as HTMLSelectElement).value).toBe(locale);
    expect(within(selector).getAllByRole("option").map((option) => (option as HTMLOptionElement).value)).toEqual([...SUPPORTED_LOCALES]);
    fireEvent.change(selector, { target: { value: "de" } });
    expect(navigation.replace).toHaveBeenCalledWith("/#experience-proof", { locale: "de" });
    fireEvent.click(screen.getByRole("button", { name: copy.navigation.soundOn }));
    expect(onSoundToggle).toHaveBeenCalledTimes(1);
  });

  it("keeps translated proof caveats and isolates public sources and ISO dates, hiding internal paths", async () => {
    const { copy, products } = await load(locale);
    const product = products.find((item) => item.claims.length > 0)!;
    const { container } = render(<ProofLedger copy={copy} product={product} today="2026-11-14" />);
    expect(screen.getAllByText(copy.proof.verified).length).toBeGreaterThan(0);
    const first = product.claims[0];
    expect(screen.getAllByText(first.statement).length).toBeGreaterThan(0);
    // K9: an internal path is never printed; a public source is an LTR link.
    // The path itself is read from the register: the page data no longer carries it (YL-041).
    const own = publicRegistry.find((record) => record.slug === product.slug)!.claims;
    for (const { id } of product.claims) {
      const claim = own.find((item) => item.id === id)!;
      if (/^https?:\/\//.test(claim.source)) {
        const link = screen.getAllByRole("link").find((item) => item.getAttribute("href") === claim.source)!;
        expect(link.closest("dd")?.getAttribute("dir")).toBe("ltr");
      } else {
        expect(screen.queryByText(claim.source)).toBeNull();
      }
    }
    expect(container.querySelector(`time[datetime="${first.verifiedAt}"]`)?.getAttribute("dir")).toBe("ltr");
    expect(screen.getAllByText(text(locale, "kaynak kodda doğrulandı", "verified in source code")).length).toBeGreaterThan(0);
  });
});

// Scene order is a visual contract (experience/ positions and wireframe variants
// are index-based). Literal list = main 069477c, deliberately not imported.
describe("homepage scene product order", () => {
  it("hands the scene the original order and filled live/beta labels", async () => {
    const original = ["braavolabs", "lifeos", "gravita", "lissom", "jablab", "ostinato", "choreia"];
    const { SCENE_PRODUCT_ORDER } = await import("@/lib/product-index");
    expect([...SCENE_PRODUCT_ORDER]).toEqual(original);
    const { products } = await load("en");
    expect(products.map((p) => p.slug)).toEqual(original);
    const label = (slug: string) => products.find((p) => p.slug === slug)!.lifecycleLabel;
    expect(label("lifeos")).toBe(en.status.live);
    expect(label("braavolabs")).toBe(en.status.beta);
    expect(label("ostinato")).toBe(en.status.live); // WEB-011: on the App Store
    expect(label("gravita")).toBe(en.status.research);
  });
});
