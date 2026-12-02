import { describe, expect, it } from "vitest";
import sitemap from "@/app/sitemap";
import { routing } from "@/i18n/routing";
import { articleNotes } from "@/data/notes";
import { publicRegistry } from "@/data/public-registry";
import { projects } from "@/data/projects";

type Entry = ReturnType<typeof sitemap>[number];
const entries = sitemap();
const languagesOf = (entry: Entry) => (entry.alternates?.languages ?? {}) as Record<string, string>;

describe("sitemap hreflang (WEB-025)", () => {
  it("lists every locale for every path, plus x-default pointing at the default locale", () => {
    for (const entry of entries) {
      const languages = languagesOf(entry);
      expect(Object.keys(languages).sort()).toEqual([...routing.locales, "x-default"].sort());
      expect(languages["x-default"]).toBe(languages[routing.defaultLocale]);
    }
  });

  it("is reciprocal: each url appears in its own alternate set", () => {
    for (const entry of entries) expect(Object.values(languagesOf(entry))).toContain(entry.url);
  });

  it("has unique urls", () => {
    const urls = entries.map((entry) => entry.url);
    expect(new Set(urls).size).toBe(urls.length);
  });
});

describe("sitemap lastModified (WEB-025)", () => {
  const dateOf = (entry: Entry) => entry.lastModified as string | undefined;

  it("dates product pages with their registry record and articles with their own date", () => {
    for (const project of projects) {
      const record = publicRegistry.find((r) => r.slug === project.slug)!;
      const own = entries.filter((e) => e.url.endsWith(`/projects/${project.slug}`));
      expect(own).toHaveLength(routing.locales.length);
      for (const entry of own) expect(dateOf(entry)).toBe(record.updatedAt);
    }
    for (const note of articleNotes) {
      for (const entry of entries.filter((e) => e.url.endsWith(`/notes/${note.slug}`))) expect(dateOf(entry)).toBe(note.date);
    }
  });

  it("only ever states an ISO date, and leaves undatable pages undated", () => {
    for (const entry of entries) {
      if (dateOf(entry)) expect(dateOf(entry)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
    const contact = entries.filter((e) => e.url.endsWith("/contact"));
    expect(contact.length).toBeGreaterThan(0);
    for (const entry of contact) expect(dateOf(entry)).toBeUndefined();
  });
});
