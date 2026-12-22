import type { MetadataRoute } from "next";
import { routing } from "@/i18n/routing";
import { projects } from "@/data/projects";
import { articleNotes } from "@/data/notes";
import { publicRegistry } from "@/data/public-registry";
import { siteOrigin } from "@/lib/site-origin";

const STATIC_PATHS = [
  "/",
  "/manifesto",
  "/transparency",
  "/start",
  "/projects",
  "/lab",
  "/notes",
  "/why-yula",
  "/operating-system",
  "/contact",
  "/consulting",
  "/support",
  "/terms",
  "/accessibility",
  "/privacy",
  "/privacy/lifeos",
  "/delete-account/lifeos",
  "/delete-account/motion",
  "/privacy/braavolabs",
  "/privacy/motion",
];


function url(origin: string, locale: string, path: string): string {
  const isDefault = locale === routing.defaultLocale;
  const prefix = isDefault ? "" : `/${locale}`;
  const tail = path === "/" ? "" : path;
  // The Turkish home is `origin/`, the address its canonical resolves to; every other page has no trailing slash.
  return `${origin}${prefix}${tail}` + (prefix || tail ? "" : "/");
}

function altLanguages(origin: string, path: string): Record<string, string> {
  return {
    ...Object.fromEntries(routing.locales.map((locale) => [locale, url(origin, locale, path)])),
    // WEB-025: the fallback for visitors whose language is not offered is the default locale.
    "x-default": url(origin, routing.defaultLocale, path),
  };
}

const latestRegistryUpdate = publicRegistry.map((record) => record.updatedAt).sort().at(-1);

/**
 * Honest `lastModified` only: a product page changes when its registry record
 * does, an article when its own date does; the two hub pages follow the latest
 * product update. Other pages (legal, contact, ...) carry no date rather than
 * a build-time guess, which crawlers learn to ignore.
 */
function lastModifiedFor(path: string): string | undefined {
  if (path === "/" || path === "/projects") return latestRegistryUpdate;
  if (path.startsWith("/projects/")) {
    const slug = path.slice("/projects/".length);
    return publicRegistry.find((record) => record.slug === slug)?.updatedAt;
  }
  if (path.startsWith("/notes/")) {
    const slug = path.slice("/notes/".length);
    return articleNotes.find((note) => note.slug === slug)?.date;
  }
  return undefined;
}

export default function sitemap(): MetadataRoute.Sitemap {
  const origin = siteOrigin();
  const dynamicProjectPaths = projects.map((p) => `/projects/${p.slug}`);
  const articlePaths = articleNotes.map((n) => `/notes/${n.slug}`);
  const allPaths = [...STATIC_PATHS, ...dynamicProjectPaths, ...articlePaths];

  const priorityFor = (path: string, isDefaultLocale: boolean): number => {
    const base = (() => {
      if (path === "/") return 1.0;
      if (path === "/projects") return 0.9;
      if (path.startsWith("/projects/")) return 0.8;
      if (path === "/transparency") return 0.8;
      if (path === "/notes" || path.startsWith("/notes/")) return 0.6;
      if (path === "/privacy" || path === "/support" || path === "/terms" || path === "/accessibility") return 0.5;
      if (path.startsWith("/privacy/")) return 0.4;
      return 0.7;
    })();
    return isDefaultLocale ? base : Math.max(0.5, base - 0.1);
  };

  return routing.locales.flatMap((locale) =>
    allPaths.map((path) => ({
      url: url(origin, locale, path),
      ...(lastModifiedFor(path) ? { lastModified: lastModifiedFor(path) } : {}),
      changeFrequency: "monthly" as const,
      priority: priorityFor(path, locale === routing.defaultLocale),
      alternates: { languages: altLanguages(origin, path) },
    })),
  );
}
