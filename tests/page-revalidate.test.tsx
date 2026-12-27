import type { ComponentProps, ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExperienceProduct } from "@/components/experience/types";
import { publicRegistry } from "@/data/public-registry";

/**
 * WEB-180-F — the home page and /transparency are fully static: no `revalidate`
 * export, and /transparency does not read the clock at render. The home page W8
 * path (flag on) still reads `now` per render; that is a separate W8 change.
 */
vi.mock("next-intl/server", () => ({
  setRequestLocale: () => {},
  getTranslations: async () => (k: string) => k,
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("notFound");
  },
}));
vi.mock("@/i18n/navigation", () => ({
  Link: (props: ComponentProps<"a">) => <a {...props} />,
}));
vi.mock("next/image", () => ({
  // eslint-disable-next-line @next/next/no-img-element
  default: ({ alt, src }: ComponentProps<"img">) => <img alt={alt} src={src} />,
}));
vi.mock("@/components/common/GlassSheen", () => ({ GlassSheen: () => null }));
vi.mock("@/components/common/StaggerWords", () => ({ StaggerWords: ({ text }: { text: string }) => <>{text}</> }));
vi.mock("@/components/common/Reveal", () => ({ Reveal: ({ children }: { children: ReactNode }) => <div>{children}</div> }));
vi.mock("@/components/experience/YulaExperience", () => ({
  YulaExperience: ({ products }: { products: ExperienceProduct[] }) => {
    void products;
    return null;
  },
}));
vi.mock("@/components/landing/HomeScenes", () => ({ HomeScenes: () => null }));

const gatedExpiries = publicRegistry
  .flatMap((r) => r.claims)
  .filter((c) => c.expiresAt)
  .map((c) => c.expiresAt as string)
  .sort();
const day = (iso: string, delta: number) => {
  const d = new Date(`${iso}T12:00:00+03:00`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d;
};
const BEFORE = day(gatedExpiries[0], -1);
const AFTER = day(gatedExpiries[gatedExpiries.length - 1], 1);

afterEach(() => vi.useRealTimers());

describe("no ISR (WEB-180-F; was SEC-WEB-01a)", () => {
  it("neither page exports revalidate (revalidate 0: fully static)", async () => {
    const home = await import("@/app/[locale]/page");
    const transparency = await import("@/app/[locale]/transparency/page");
    for (const mod of [home, transparency]) {
      expect("revalidate" in mod).toBe(false);
    }
  }, 30000);

  it("/transparency renders without reading the clock", async () => {
    const { default: TransparencyPage } = await import("@/app/[locale]/transparency/page");
    // Same module, two renders on opposite sides of every claim expiry: the output
    // must be identical, i.e. nothing in the render depends on the clock.
    const render = async (now: Date) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(now);
      const ui = await TransparencyPage({ params: Promise.resolve({ locale: "tr" }) });
      return JSON.stringify(ui);
    };
    const before = await render(BEFORE);
    const after = await render(AFTER);
    expect(after).toBe(before);
  }, 30000);

  it("same module, two renders at different clocks: withheld set changes", async () => {
    const { default: LandingPage } = await import("@/app/[locale]/page");
    const withheld = async (now: Date) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(now);
      const ui = await LandingPage({ params: Promise.resolve({ locale: "tr" }) });
      // The opening stands in a part of its own for React (Activity), so its element is that part's child.
      type Part = { props: { products?: ExperienceProduct[]; children?: Part } };
      const children = (ui as unknown as { props: { children: Part[] } }).props.children;
      const products = children.map((c) => c.props.children ?? c).find((c) => c.props.products)!.props.products!;
      return products.flatMap((p) => p.claims).filter((c) => c.withheld).length;
    };
    const before = await withheld(BEFORE);
    const after = await withheld(AFTER);
    expect(before).toBe(0);
    expect(after).toBeGreaterThan(before);
  });
});
