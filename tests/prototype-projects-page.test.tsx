import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import PrototypeProjectsPage, { metadata } from "@/app/[locale]/prototype/projects/page";
import { copyFor } from "@/components/prototype/copy";
import { publicRegistry } from "@/data/public-registry";

const setRequestLocale = vi.hoisted(() => vi.fn());
const captured = vi.hoisted(() => ({ props: undefined as undefined | Record<string, unknown> }));
vi.mock("next-intl/server", () => ({ setRequestLocale }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("@/components/prototype/UniverseExplorer", () => ({
  UniverseExplorer: (props: Record<string, unknown>) => {
    captured.props = props;
    return <div data-explorer="" />;
  },
}));
vi.mock("@/components/common/GlassSheen", () => ({ GlassSheen: () => null }));

const render = async (locale: string, sp: { katman?: string; durum?: string } = {}) =>
  renderToStaticMarkup(
    await PrototypeProjectsPage({ params: Promise.resolve({ locale }), searchParams: Promise.resolve(sp) }),
  );

beforeEach(() => {
  captured.props = undefined;
  setRequestLocale.mockClear();
});
afterEach(() => vi.unstubAllEnvs());

describe("prototype products page", () => {
  it("is never indexed", () => {
    expect(metadata.robots).toEqual({ index: false, follow: false });
  });

  it("answers 404 while the prototype gate is closed", async () => {
    vi.stubEnv("UX_PROTOTYPE", "");
    await expect(render("en")).rejects.toThrow("NEXT_NOT_FOUND");
    expect(captured.props).toBeUndefined();
  });

  it("renders the explorer with one entry per registry record when the gate is open", async () => {
    vi.stubEnv("UX_PROTOTYPE", "1");
    const html = await render("en");
    const c = copyFor("en");
    expect(setRequestLocale).toHaveBeenCalledExactlyOnceWith("en");
    expect(html).toContain(c.universe.title);
    expect(html).toContain("data-explorer");
    expect((captured.props!.entries as unknown[]).length).toBe(publicRegistry.length);
    expect(captured.props!.locale).toBe("en");
    expect(captured.props!.initialSlug).toBeUndefined();
  });

  it("preselects a product that exists and ignores one that does not", async () => {
    vi.stubEnv("UX_PROTOTYPE", "1");
    const slug = publicRegistry[0].slug;
    await render("tr", { katman: slug });
    expect(captured.props!.initialSlug).toBe(slug);
    await render("tr", { katman: "no-such-product" });
    expect(captured.props!.initialSlug).toBeUndefined();
  });

  it("passes a known status filter on and falls back to all for anything else", async () => {
    vi.stubEnv("UX_PROTOTYPE", "1");
    await render("en");
    expect(captured.props!.initialFilter).toBe("all");
    await render("en", { durum: "beta" });
    expect(captured.props!.initialFilter).toBe("beta");
    await render("en", { durum: "nonsense" });
    expect(captured.props!.initialFilter).toBe("all");
  });

  it("wraps other languages in an English fallback scope", async () => {
    vi.stubEnv("UX_PROTOTYPE", "1");
    expect(await render("de")).toContain('lang="en" dir="ltr"');
    expect(await render("tr")).not.toContain('dir="ltr"');
  });
});
