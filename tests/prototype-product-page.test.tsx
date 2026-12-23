import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import PrototypeProductPage, { metadata } from "@/app/[locale]/prototype/projects/[slug]/page";
import { copyFor } from "@/components/prototype/copy";
import { accessFor, badgeKindFor } from "@/components/prototype/universe";
import { getProjectBySlug } from "@/data/projects";
import { publicRegistry } from "@/data/public-registry";

const setRequestLocale = vi.hoisted(() => vi.fn());
const panel = vi.hoisted(() => ({ props: undefined as undefined | Record<string, unknown> }));
vi.mock("next-intl/server", () => ({ setRequestLocale }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("next/image", () => ({
  default: ({ src, alt }: { src: string; alt: string }) => <span data-image-src={src} data-alt={alt} />,
}));
const FIXTURE_SHOT = vi.hoisted(() => ({
  path: "/fixture-shot.png",
  sourceBuild: "fixture",
  capturedAt: "2026-01-02",
  altTr: "Fixture ekran",
  altEn: "Fixture screen",
}));
const REGISTRY_ONLY_SLUG = "registry-only";
// No registry record carries a screenshot today, so the first record gets one here.
// One extra record has no project entry: the page must 404 for it (registry AND project are both required).
vi.mock("@/data/public-registry", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/data/public-registry")>();
  return {
    ...original,
    publicRegistry: [
      ...original.publicRegistry.map((r, i) => (i === 0 ? { ...r, screenshots: [FIXTURE_SHOT] } : r)),
      { ...original.publicRegistry[1], slug: "registry-only" },
    ],
  };
});
vi.mock("@/i18n/navigation", () => ({ Link: "a" }));
vi.mock("@/components/common/GlassSheen", () => ({ GlassSheen: () => null }));
vi.mock("@/components/prototype/SimulationPanel", () => ({
  SimulationPanel: (props: Record<string, unknown>) => {
    panel.props = props;
    return <div data-simulation="" />;
  },
}));
vi.mock("@/components/prototype/ResponsiveDetails", () => ({
  ResponsiveDetails: ({ id, title, children }: { id: string; title: string; children: React.ReactNode }) => (
    <section data-details={id} aria-label={title}>{children}</section>
  ),
}));

const FIXTURE_SLUG = publicRegistry[0].slug;
const records = publicRegistry.filter((r) => getProjectBySlug(r.slug));
const shipped = records.find((r) => ["live", "beta"].includes(badgeKindFor(r.lifecycle)))!;
const research = records.find((r) => !["live", "beta"].includes(badgeKindFor(r.lifecycle)))!;

const render = async (locale: string, slug: string) =>
  renderToStaticMarkup(await PrototypeProductPage({ params: Promise.resolve({ locale, slug }) }));

beforeEach(() => {
  panel.props = undefined;
  setRequestLocale.mockClear();
  vi.stubEnv("UX_PROTOTYPE", "1");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("prototype product page", () => {
  it("has a shipped and a not-yet-shipped product to test against", () => {
    expect(shipped).toBeDefined();
    expect(research).toBeDefined();
  });

  it("is never indexed", () => {
    expect(metadata.robots).toEqual({ index: false, follow: false });
  });

  it("answers 404 while the gate is closed, and for an unknown slug", async () => {
    vi.stubEnv("UX_PROTOTYPE", "");
    await expect(render("en", shipped.slug)).rejects.toThrow("NEXT_NOT_FOUND");
    vi.stubEnv("UX_PROTOTYPE", "1");
    await expect(render("en", "no-such-product")).rejects.toThrow("NEXT_NOT_FOUND");
    await expect(render("en", REGISTRY_ONLY_SLUG)).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("shows features and the short text of a shipped product, and passes its access to the panel", async () => {
    const project = getProjectBySlug(shipped.slug)!;
    const d = copyFor("en").detail;
    const html = await render("en", shipped.slug);
    expect(setRequestLocale).toHaveBeenCalledExactlyOnceWith("en");
    expect(html).toContain(project.name);
    expect(html).toContain(d.s2empty);
    expect(html).not.toContain(d.s2research);
    expect(html).not.toContain(d.s3none);
    for (const f of project.features) expect(html).toContain(f.title.en.replace(/&/g, "&amp;"));
    expect(panel.props).toMatchObject({
      locale: "en",
      name: project.name,
      badge: badgeKindFor(shipped.lifecycle),
      access: accessFor(shipped, project),
    });
  });

  it("says the product is still research when it has not shipped", async () => {
    const c = copyFor("en");
    const html = await render("en", research.slug);
    expect(html).toContain(c.researchNote);
    expect(html).toContain(c.detail.s2research);
    expect(html).toContain(c.detail.s3none);
    expect(html).not.toContain(c.detail.s2empty);
  });

  it("links privacy and support from the record, and the transparency page", async () => {
    const html = await render("en", shipped.slug);
    expect(html.split(`href="${shipped.privacyUrl}"`).length - 1).toBe(2);
    expect(html.split(`href="${shipped.supportUrl}"`).length - 1).toBe(2);
    expect(html).toContain('href="/transparency"');
    expect(html).toContain('href="/prototype/projects"');
  });

  it("lists the screenshots of a record that has them (injected: no real record has one yet)", async () => {
    const html = await render("en", FIXTURE_SLUG);
    expect(html).toContain(`data-image-src="${FIXTURE_SHOT.path}"`);
    expect(html).toContain(`data-alt="${FIXTURE_SHOT.altEn}"`);
    expect(html).toContain(FIXTURE_SHOT.capturedAt);
    expect(html).not.toContain(copyFor("en").detail.s4empty);
  });

  it("says there are no screenshots for a record that has none", async () => {
    const without = records.find((r) => r.screenshots.length === 0)!;
    expect(without, "a record without screenshots").toBeDefined();
    expect(without.slug).not.toBe(FIXTURE_SLUG);
    expect(without.screenshots).toHaveLength(0);
    expect(await render("en", without.slug)).toContain(copyFor("en").detail.s4empty);
  });

  it("prints the claim count and the update date of the record", async () => {
    // The page counts stale claims against the clock; pin it so the result does not depend on the day.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-16T12:00:00Z"));
    const html = await render("tr", shipped.slug);
    expect(shipped.claims.length).toBeGreaterThan(0);
    expect(shipped.claims.every((c) => c.expiresAt >= "2026-12-16")).toBe(true);
    expect(html).toContain(shipped.updatedAt);
    expect(html).toContain(copyFor("tr").detail.s6claims(shipped.claims.length, 0));
  });

  it("counts a claim as ended from midnight in Istanbul on, three hours before the day changes in UTC (YL-038b)", async () => {
    const day = shipped.claims.map((c) => c.expiresAt).sort()[0];
    const ended = shipped.claims.filter((c) => c.expiresAt === day).length;
    const midnight = Date.parse(`${day}T21:00:00.000Z`);
    const told = (stale: number) => copyFor("tr").detail.s6claims(shipped.claims.length, stale);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(midnight - 1));
    expect(await render("tr", shipped.slug)).toContain(told(0));
    vi.setSystemTime(new Date(midnight));
    expect(await render("tr", shipped.slug)).toContain(told(ended));
  });
});
