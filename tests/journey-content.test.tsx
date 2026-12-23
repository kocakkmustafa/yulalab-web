import { readFileSync } from "node:fs";
import path from "node:path";
// @ts-expect-error The existing jsdom runtime has no installed declarations; keep this Node-only harness without adding a dependency.
import { JSDOM } from "jsdom";
import { createTranslator, NextIntlClientProvider } from "next-intl";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { articleNotes, notes } from "@/data/notes";
import { SUPPORTED_LOCALES } from "@/i18n/locales";

/** YL-105 (W5): notes, legal and accessibility pages in the new look. Not one word may differ from the page with the switch off. */
const root = path.resolve(import.meta.dirname, "..");
const messagesOf = (locale: string) => JSON.parse(readFileSync(path.join(root, "messages", `${locale}.json`), "utf8"));
const fail = (error: Error): never => { throw error; };
vi.mock("next-intl/server", () => ({
  setRequestLocale: () => undefined,
  getTranslations: async ({ locale, namespace }: { locale: string; namespace: string }) => createTranslator({ locale, namespace, messages: messagesOf(locale), onError: fail }),
}));

type Module = { default: (props: { params: Promise<{ locale: string; slug: string }> }) => Promise<ReactElement> };
const PAGES: Record<string, () => Promise<unknown>> = {
  "/notes": () => import("@/app/[locale]/notes/page"),
  "/notes/<slug>": () => import("@/app/[locale]/notes/[slug]/page"),
  "/terms": () => import("@/app/[locale]/terms/page"),
  "/privacy": () => import("@/app/[locale]/privacy/page"),
  "/privacy/lifeos": () => import("@/app/[locale]/privacy/lifeos/page"),
  "/privacy/braavolabs": () => import("@/app/[locale]/privacy/braavolabs/page"),
  "/privacy/burunfarki": () => import("@/app/[locale]/privacy/burunfarki/page"),
  "/privacy/motion": () => import("@/app/[locale]/privacy/motion/page"),
  "/delete-account/lifeos": () => import("@/app/[locale]/delete-account/lifeos/page"),
  "/delete-account/motion": () => import("@/app/[locale]/delete-account/motion/page"),
  "/accessibility": () => import("@/app/[locale]/accessibility/page"),
};

async function open(page: string, locale: string, on: boolean): Promise<Document> {
  vi.stubEnv("NEXT_PUBLIC_JOURNEY_PAGES", on ? "1" : "0");
  const { default: Page } = (await PAGES[page]()) as Module;
  const html = renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={messagesOf(locale)} timeZone="UTC" onError={fail}>
      {await Page({ params: Promise.resolve({ locale, slug: articleNotes[0].slug }) })}
    </NextIntlClientProvider>,
  );
  return new JSDOM(html).window.document;
}
const headings = (doc: Document) => [...doc.querySelectorAll("h2, h3")];
const ids = (doc: Document) => [...doc.querySelectorAll("[id]")].map((el) => el.id);
afterEach(() => vi.unstubAllEnvs());

describe.each(Object.keys(PAGES))("%s", (page) => {
  it("has the same words, byte for byte, with the new look on, in 14 languages, forms closed and open", async () => {
    for (const forms of ["0", "1"]) for (const locale of SUPPORTED_LOCALES) {
      vi.stubEnv("LEADS_ENABLED", forms);
      const [off, on] = [await open(page, locale, false), await open(page, locale, true)];
      expect(off.body.textContent!.length, locale).toBeGreaterThan(200);
      expect(on.body.textContent === off.body.textContent, `${locale} forms ${forms}`).toBe(true);
      expect(on.querySelectorAll("[data-journey=content]"), locale).toHaveLength(1);
      expect(off.querySelector("[data-journey], [data-linked-heading]"), locale).toBeNull();
    }
  }, 120_000);

  it("links every heading directly, by an address that is the same in every language", async () => {
    vi.stubEnv("LEADS_ENABLED", "1");
    let first: string[] | undefined;
    for (const locale of SUPPORTED_LOCALES) {
      const doc = await open(page, locale, true);
      expect(new Set(ids(doc)).size, `${locale}: an id twice`).toBe(ids(doc).length);
      const targets = headings(doc).map((heading) => {
        const link = heading.parentElement!.querySelector(":scope > a");
        expect(link, `${locale}: ${heading.textContent}`).not.toBeNull();
        expect(link!.getAttribute("aria-labelledby")).toBe(heading.id); // Its name is the heading, in the language of the page.
        expect(link!.textContent).toBe("");
        const to = link!.getAttribute("href")!.slice(1);
        expect(to).toMatch(/^[a-z0-9-]+$/);
        expect(doc.getElementById(to)?.contains(heading), to).toBe(true);
        return to;
      });
      expect(targets.length, locale).toBeGreaterThan(0);
      first ??= targets;
      expect(targets, locale).toEqual(first);
    }
  }, 120_000);

  it("keeps every address inside the page that works today", async () => {
    const [off, on] = [await open(page, "en", false), await open(page, "en", true)];
    expect(ids(off).filter((id) => !ids(on).includes(id))).toEqual([]);
  });
});

it("a note keeps its own address on the list", async () => {
  const doc = await open("/notes", "tr", true);
  for (const { slug } of notes) expect(doc.getElementById(slug)?.tagName).toBe("ARTICLE");
});

it("the styles come only with the frame, and the frame only behind the switch", () => {
  const source = readFileSync(path.join(root, "src/components/journey/content.tsx"), "utf8");
  expect(source).not.toMatch(/^import (?!type)/m);
  expect(source).toMatch(/if \(process\.env\.NEXT_PUBLIC_JOURNEY_PAGES === "1"\) \{\n\s+const \{ ContentFrame \} = await import\("\.\/ContentFrame"\);/);
});

/** A bare date in Arabic text is turned round (02-12-2026); globals.css keeps what stands in `time` together. */
it.each(["privacy/lifeos", "privacy/braavolabs", "privacy/motion", "privacy/burunfarki", "terms", "accessibility", "delete-account/lifeos", "delete-account/motion"])("%s: the day of the last update stands in a time element", (name) => {
  expect(readFileSync(path.join(root, "src/app/[locale]", name, "page.tsx"), "utf8")).toContain('"Last updated")}: <time dateTime={LAST_UPDATED}>{LAST_UPDATED}</time>');
});
