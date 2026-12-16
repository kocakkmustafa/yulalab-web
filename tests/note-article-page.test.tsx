import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import type { ReactElement } from "react";
import NoteArticlePage, { generateMetadata } from "@/app/[locale]/notes/[slug]/page";
import { articleNotes } from "@/data/notes";
import { localeAlternates } from "@/i18n/locales";
import { localized } from "@/lib/localized";
import { notFoundMetadata } from "@/lib/not-found-metadata";
import en from "../messages/en.json";

const setRequestLocale = vi.hoisted(() => vi.fn());
vi.mock("next-intl/server", () => ({ setRequestLocale }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("@/i18n/navigation", () => ({ Link: "a" }));
vi.mock("@/components/common/GlassSheen", () => ({ GlassSheen: () => null }));
vi.mock("@/components/common/StaggerWords", () => ({ StaggerWords: ({ text }: { text: string }) => <span>{text}</span> }));

const note = articleNotes[0];
const params = (locale: string, slug: string) => Promise.resolve({ locale, slug });
const failOnIntlError = (error: Error): never => {
  throw error;
};
const render = (element: ReactElement) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={en} timeZone="UTC" onError={failOnIntlError}>
      {element}
    </NextIntlClientProvider>,
  );
const escaped = (value: string) => renderToStaticMarkup(<>{value}</>);

beforeEach(() => setRequestLocale.mockClear());

describe("note article route", () => {
  it("takes title and description from the note and builds the canonical address", async () => {
    const trMeta = await generateMetadata({ params: params("tr", note.slug) });
    const enMeta = await generateMetadata({ params: params("en", note.slug) });
    expect(trMeta.title).toBe(localized(note.title, "tr"));
    expect(trMeta.alternates?.canonical).toBe(`/notes/${note.slug}`);
    expect(enMeta.description).toBe(localized(note.body, "en"));
    expect(enMeta.alternates?.canonical).toBe(`/en/notes/${note.slug}`);
    expect(enMeta.alternates?.languages).toEqual(localeAlternates(`/notes/${note.slug}`));
    expect(enMeta.alternates?.languages).toHaveProperty("x-default");
  });

  it("gives not-found metadata for an unknown slug", async () => {
    const meta = await generateMetadata({ params: params("en", "nope") });
    expect(meta).toEqual(notFoundMetadata("en"));
  });

  it("prints title, date, every paragraph and every source with its verification date", async () => {
    const html = render(await NoteArticlePage({ params: params("en", note.slug) }));
    expect(setRequestLocale).toHaveBeenCalledExactlyOnceWith("en");
    expect(html).toContain(escaped(localized(note.title, "en")));
    expect(html).toContain(`<time dateTime="${note.date}"`);
    for (const paragraph of note.paragraphs) expect(html).toContain(escaped(localized(paragraph, "en")));
    for (const source of note.sources) {
      expect(html).toContain(escaped(source.label));
      expect(html).toContain(escaped(source.ref));
      expect(html).toContain(escaped(en.notes.verifiedOn.replace("{date}", source.verifiedAt)));
    }
    expect(html).toContain('data-testid="article-sources"');
    expect(html).toContain('href="/transparency"');
    expect(html).toContain('href="/notes"');
  });
});
