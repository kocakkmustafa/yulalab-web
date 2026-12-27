import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next-intl/server", () => ({
  setRequestLocale: vi.fn(),
  getTranslations: async ({ namespace }: { namespace: string }) => (key: string) => `${namespace}.${key}`,
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("@/components/common/TrackView", () => ({ TrackView: () => null }));
vi.mock("@/components/landing/HomeScenes", () => ({ HomeScenes: () => null }));
vi.mock("@/components/experience/YulaExperience", () => ({ YulaExperience: () => null }));

type Page = (a: { params: Promise<{ locale: string }> }) => Promise<unknown>;

// Each case swaps one data module for a drifted copy and loads the page fresh.
async function load(drift: { projects?: (p: unknown[]) => unknown[]; registry?: (r: unknown[]) => unknown[] } = {}) {
  vi.resetModules();
  if (drift.projects) {
    const real = await vi.importActual<typeof import("@/data/projects")>("@/data/projects");
    vi.doMock("@/data/projects", () => ({ ...real, projects: drift.projects!([...real.projects]) }));
  }
  if (drift.registry) {
    const real = await vi.importActual<typeof import("@/data/public-registry")>("@/data/public-registry");
    vi.doMock("@/data/public-registry", () => ({ ...real, publicRegistry: drift.registry!([...real.publicRegistry]) }));
  }
  return (await import("@/app/[locale]/page")).default as Page;
}
const run = (page: Page, locale = "en") => page({ params: Promise.resolve({ locale }) });

beforeEach(() => {
  vi.unstubAllEnvs();
});
afterEach(() => {
  vi.doUnmock("@/data/projects");
  vi.doUnmock("@/data/public-registry");
  vi.unstubAllEnvs();
});

// The opening stands in a part of its own for React (Activity), so its element is that part's child.
type Part = { props: Record<string, unknown> & { children: Part } };

describe("home page", () => {
  it("renders the flag-off showcase with its restated h1 and refuses an unknown locale", async () => {
    const page = await load();
    const tree = JSON.stringify(await run(page, "tr"));
    expect(tree).toContain("site.title");
    await expect(run(page, "xx")).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("hands the journey to the experience when the build flag is on", async () => {
    vi.stubEnv("NEXT_PUBLIC_W8_EXPERIENCE", "1");
    const page = await load();
    const tree = (await run(page)) as { props: { children: Part[] } };
    const experience = tree.props.children[1]!.props.children.props as unknown as { products: unknown[]; copy: { locale: string } };
    expect(experience.products.length).toBeGreaterThan(5);
    expect(experience.copy.locale).toBe("en");
  });

  it("stops the build when a scene product is missing from the projects", async () => {
    const page = await load({ projects: (p) => p.slice(1) });
    await expect(run(page)).rejects.toThrow(/scene product missing from projects/);
  });

  it("stops the build when the scene order no longer covers every project", async () => {
    const page = await load({ projects: (p) => [...p, { ...(p[0] as object), slug: "extra-product" }] });
    await expect(run(page)).rejects.toThrow(/scene order drifted/);
  });

  it("stops the build when the project order drifts from the product index", async () => {
    const page = await load({ projects: (p) => p.reverse() });
    await expect(run(page)).rejects.toThrow(/project order drifted/);
  });

  it("stops the build on a duplicate registry record", async () => {
    const page = await load({ registry: (r) => [...r, r[0]] });
    await expect(run(page)).rejects.toThrow(/Duplicate public registry record/);
  });

  it("stops the build when the registry and projects do not join one-to-one", async () => {
    const page = await load({ registry: (r) => [...r, { ...(r[0] as object), slug: "stranger" }] });
    await expect(run(page)).rejects.toThrow(/not one-to-one; unexpected records: stranger/);
    // YL-022: the projects take their name from the record, so a missing record is now also refused where the
    // project is built (from-record.ts); either sentence is a stop, the build never goes on.
    await expect((async () => run(await load({ registry: (r) => r.slice(1) })))()).rejects.toThrow(/not one-to-one; unexpected records: none|No public registry record for product: /);
  });

  it("the card shows the record's name: a renamed record renames the product (the name cannot differ any more)", async () => {
    vi.stubEnv("NEXT_PUBLIC_W8_EXPERIENCE", "1");
    const renamed = await load({
      registry: (r) => r.map((x, i) => (i === 0 ? { ...(x as object), name: "Renamed" } : x)),
    });
    const tree = (await run(renamed)) as { props: { children: Part[] } };
    const products = (tree.props.children[1]!.props.children.props as unknown as { products: { slug: string; name: string }[] }).products;
    const first = (await vi.importActual<typeof import("@/data/public-registry")>("@/data/public-registry")).publicRegistry[0]!;
    expect(products.find((p) => p.slug === first.slug)?.name).toBe("Renamed");
  });

  it("stops the build when a product route differs from its registry record", async () => {
    const rerouted = await load({
      registry: (r) =>
        r.map((x, i) => {
          const rec = x as { primaryCta: object };
          return i === 0 ? { ...rec, primaryCta: { ...rec.primaryCta, url: "/elsewhere" } } : x;
        }),
    });
    await expect(run(rerouted)).rejects.toThrow(/product route mismatch/);
  });
});
