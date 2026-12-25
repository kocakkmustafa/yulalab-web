import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import type { ReactElement } from "react";
import NotesPage, { generateMetadata } from "@/app/[locale]/notes/page";
import { notes } from "@/data/notes";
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

describe("notes page metadata", () => {
  it("canonical is the bare path for English and prefixed for the rest", async () => {
    const meta = async (locale: string) => generateMetadata({ params: Promise.resolve({ locale }) });
    expect((await meta("en")).alternates?.canonical).toBe("/notes");
    expect((await meta("tr")).alternates?.canonical).toBe("/tr/notes");
    expect((await meta("fr")).alternates?.canonical).toBe("/fr/notes");
  });

  it("advertises the Turkish feed to Turkish and the English feed to every other language", async () => {
    const feed = async (locale: string) =>
      (await generateMetadata({ params: Promise.resolve({ locale }) })).alternates?.types as Record<string, string>;
    expect((await feed("tr"))["application/rss+xml"]).toBe("/rss.xml");
    expect((await feed("en"))["application/rss+xml"]).toBe("/rss/en.xml");
    expect((await feed("ja"))["application/rss+xml"]).toBe("/rss/en.xml");
  });
});

describe("notes page body", () => {
  it("pins the request locale", async () => {
    setRequestLocale.mockClear();
    await NotesPage({ params: Promise.resolve({ locale: "tr" }) });
    expect(setRequestLocale).toHaveBeenCalledExactlyOnceWith("tr");
  });

  it("renders one anchored article per note, in data order, with its date", async () => {
    const html = render(await NotesPage({ params: Promise.resolve({ locale: "en" }) }), "en");
    const ids = [...html.matchAll(/<article[^>]* id="([^"]+)"/g)].map((m) => m[1]);
    expect(ids).toEqual(notes.map((n) => n.slug));
    for (const note of notes) {
      expect(html).toContain(`<time dateTime="${note.date}"`);
      expect(html).toContain(escaped(note.title.en));
      expect(html).toContain(escaped(note.body.en));
    }
  });

  it("links to a full page only for articles, never for changelog entries", async () => {
    const html = render(await NotesPage({ params: Promise.resolve({ locale: "en" }) }), "en");
    const links = [...html.matchAll(/href="(\/notes\/[^"]+)"/g)].map((m) => m[1]);
    expect(links).toEqual(notes.filter((n) => n.kind === "article").map((n) => `/notes/${n.slug}`));
    expect(notes.some((n) => n.kind === "changelog")).toBe(true);
  });

  it("uses the Turkish note text and read-link label for tr", async () => {
    const html = render(await NotesPage({ params: Promise.resolve({ locale: "tr" }) }), "tr");
    expect(html).toContain(escaped(notes[0].title.tr));
    expect(html).toContain(escaped(tr.notes.readArticle));
    expect(html).not.toContain(escaped(notes[0].title.en));
  });
});
