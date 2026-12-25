// @vitest-environment jsdom
// YL-018e. The LifeOS card of the 3D home page gets an address the page has already localized
// (`localePath(locale, "/projects/lifeos")`). The card must not add the language a second time
// (it did: `/en/en/projects/lifeos`). Rendered with the real next-intl navigation and provider.
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { StellaContent } from "@/components/experience/StellaContent";
import type { ExperienceProduct } from "@/components/experience/types";
import { localePath } from "@/i18n/locales";

afterEach(cleanup);

function lifeosHref(locale: string): string | null {
  const product = {
    slug: "lifeos",
    name: "LifeOS",
    short: "short",
    tagline: "tagline",
    ctaLabel: "Open",
    href: localePath(locale, "/projects/lifeos"),
  } as unknown as ExperienceProduct;
  const { container } = render(
    <NextIntlClientProvider locale={locale} messages={{}}>
      <StellaContent product={product} headingId="stella-title" />
    </NextIntlClientProvider>,
  );
  return container.querySelector("h2 a")?.getAttribute("href") ?? null;
}

describe("StellaContent LifeOS link", () => {
  it.each([
    ["tr", "/tr/projects/lifeos"],
    ["en", "/projects/lifeos"],
    ["de", "/de/projects/lifeos"],
    ["ar", "/ar/projects/lifeos"],
  ])("%s: the address carries the language once", (locale, expected) => {
    expect(lifeosHref(locale)).toBe(expected);
  });
});
