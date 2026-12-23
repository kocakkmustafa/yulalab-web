// @vitest-environment jsdom
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { createTranslator, NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { workingFirst } from "@/components/journey/order";
import { projects } from "@/data/projects";
import { publicRegistry } from "@/data/public-registry";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { localized } from "@/lib/localized";
import { lifecycleRank, productPosition } from "@/lib/product-index";
import { storeSlotsOf } from "@/lib/store-slots";
import type { ProjectStatus } from "@/lib/types";

/** YL-104 (W4): the projects list in the new look, behind NEXT_PUBLIC_JOURNEY_PAGES. The browser part: e2e/journey-projects.spec.ts. */
const root = path.resolve(import.meta.dirname, "..");
const messagesOf = (locale: string) => JSON.parse(readFileSync(path.join(root, "messages", `${locale}.json`), "utf8"));
const fail = (error: Error): never => { throw error; };
vi.mock("next-intl/server", () => ({
  setRequestLocale: () => undefined,
  getTranslations: async ({ locale, namespace }: { locale: string; namespace: string }) => createTranslator({ locale, namespace, messages: messagesOf(locale), onError: fail }),
}));

async function open(locale: string): Promise<Document> {
  const { default: Page } = await import("@/app/[locale]/projects/page");
  const html = renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={messagesOf(locale)} timeZone="UTC" onError={fail}>
      {await Page({ params: Promise.resolve({ locale }) })}
    </NextIntlClientProvider>,
  );
  return new DOMParser().parseFromString(html, "text/html");
}
const rows = (doc: Document) => [...doc.querySelectorAll<HTMLElement>("[data-journey-row]")];
afterEach(() => vi.unstubAllEnvs());

describe("order", () => {
  const product = (slug: string, status: ProjectStatus) => ({ slug, status });

  it("puts what works first, whatever the place in the site order", () => {
    const list = [product("lifeos", "research"), product("braavolabs", "in-development"), product("jablab", "live"), product("gravita", "beta"), product("ostinato", "live"), product("choreia", "coming-soon")];
    expect(workingFirst(list).map(({ state, items }) => [state, items.map(({ slug }) => slug)])).toEqual([
      ["live", ["ostinato", "jablab"]], ["beta", ["gravita"]], ["research", ["lifeos"]], ["comingSoon", ["braavolabs", "choreia"]],
    ]);
    expect(workingFirst([])).toEqual([]);
  });

  it("is the order of the product record today, and loses no product", () => {
    const shown = workingFirst(projects).flatMap(({ items }) => items.map(({ slug }) => slug));
    const record = [...publicRegistry].filter(({ slug }) => projects.some((p) => p.slug === slug))
      .sort((a, b) => lifecycleRank(a.lifecycle) - lifecycleRank(b.lifecycle) || productPosition(a.slug) - productPosition(b.slug)).map(({ slug }) => slug);
    expect(shown).toEqual(record);
    expect(shown).toHaveLength(projects.length);
  });
});

describe("the page", () => {
  it.each(["0", "", "true"])("keeps today's list while the switch is %j", async (value) => {
    vi.stubEnv("NEXT_PUBLIC_JOURNEY_PAGES", value);
    const doc = await open("en");
    expect(doc.querySelector("[data-journey]")).toBeNull();
    expect(doc.querySelector("[data-testid=product-universe]")).not.toBeNull();
  });

  it.each([...SUPPORTED_LOCALES])("%s: one title, every product with its own words and address", async (locale) => {
    vi.stubEnv("NEXT_PUBLIC_JOURNEY_PAGES", "1");
    const messages = messagesOf(locale);
    const doc = await open(locale);
    expect([...doc.querySelectorAll("h1")].map((h) => h.textContent)).toEqual([messages.projectsIndex.title]);
    expect(rows(doc)).toHaveLength(projects.length);
    for (const project of projects) {
      const row = doc.getElementById(project.slug)!;
      const link = row.querySelector("h3 a")!;
      expect(link.textContent).toBe(project.name);
      expect(link.getAttribute("href")).toBe(`${locale === "tr" ? "" : `/${locale}`}/projects/${project.slug}`);
      expect(row.textContent).toContain(localized(project.tagline, locale));
      expect(row.textContent).toContain(localized(project.category, locale));
    }
    for (const section of doc.querySelectorAll("section")) expect(doc.getElementById(section.getAttribute("aria-labelledby")!)?.textContent).toBe(messages.status[section.dataset.state!]);
  });

  it("links a store only where the record has a public address, and research has none", async () => {
    vi.stubEnv("NEXT_PUBLIC_JOURNEY_PAGES", "1");
    const doc = await open("en");
    for (const project of projects) {
      const shown = [...doc.getElementById(project.slug)!.querySelectorAll<HTMLElement>("[data-store]")].map((el) => [el.dataset.store, el.querySelector("a")?.getAttribute("href")]);
      expect(shown, project.slug).toEqual((storeSlotsOf(project) ?? []).map(({ kind, href }) => [kind, href]));
      if (project.status === "research") expect(shown).toEqual([]);
    }
    for (const a of doc.querySelectorAll("[data-store] a")) expect(a.getAttribute("aria-label")).toContain(a.textContent!); // The visible word is in the name.
  });

  it("shows the real icons, late and without words of their own", async () => {
    vi.stubEnv("NEXT_PUBLIC_JOURNEY_PAGES", "1");
    const images = [...(await open("en")).querySelectorAll("img")];
    expect(images).toHaveLength(projects.length);
    for (const img of images) {
      const file = decodeURIComponent(img.getAttribute("src")!).match(/\/projects\/[a-z]+\/icon-512\.webp/)?.[0]; // Any loader: its address names the file.
      expect(file && existsSync(path.join(root, "public", file)), img.getAttribute("src")!).toBe(true);
      expect([img.getAttribute("alt"), img.getAttribute("loading")]).toEqual(["", "lazy"]);
    }
  });
});

describe("the switch", () => {
  it("is fixed at build, on only with exactly 1, and the code is asked for only behind it", () => {
    expect(readFileSync(path.join(root, "next.config.mjs"), "utf8")).toContain('NEXT_PUBLIC_JOURNEY_PAGES: process.env.NEXT_PUBLIC_JOURNEY_PAGES === "1" ? "1" : "0"');
    const page = readFileSync(path.join(root, "src/app/[locale]/projects/page.tsx"), "utf8");
    expect(page).toMatch(/if \(process\.env\.NEXT_PUBLIC_JOURNEY_PAGES === "1"\) \{\n\s+const \{ JourneyProjects \} = await import\("@\/components\/journey\/JourneyProjects"\);/);
    expect(page).not.toMatch(/^import .*components\/journey/m);
  });
});
