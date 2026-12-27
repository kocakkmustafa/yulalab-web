// @vitest-environment jsdom
// YL-085: what keeps a press on a loading product page, and the opening of the phone menu, short.
import { renderToString } from "react-dom/server";
import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ComponentProps } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { LocaleSwitcher } from "@/components/layout/LocaleSwitcher";
import { ProductPage } from "@/components/projects/ProductPage";
import { projects } from "@/data/projects";
import en from "../messages/en.json";

vi.mock("@/i18n/navigation", () => ({
  Link: ({ prefetch: _prefetch, ...props }: ComponentProps<"a"> & { prefetch?: boolean }) => <a {...props} />,
  usePathname: () => "/",
  useRouter: () => ({ replace: () => {} }),
}));
afterEach(cleanup);

it.each(projects.map((p) => p.slug))("%s: the page is taken over in parts, and a press on its title takes over none of them", (slug) => {
  const html = renderToString(
    <NextIntlClientProvider locale="en" messages={en} timeZone="Europe/Istanbul">
      <ProductPage project={projects.find((p) => p.slug === slug)!} />
    </NextIntlClientProvider>,
  );
  // React marks where a part of its own begins and ends.
  const marks = [...html.matchAll(/<!--(\/?)&-->/g)];
  expect(marks.filter((m) => !m[1])).toHaveLength(5);
  const partsAround = (text: string) => {
    const at = html.indexOf(text);
    expect(at, text).toBeGreaterThan(0);
    return marks.filter((m) => m.index < at).reduce((n, m) => n + (m[1] ? -1 : 1), 0);
  };
  expect(partsAround("<h1")).toBe(0);
  for (const text of ['data-testid="project-strip"', 'data-testid="product-access"', 'data-testid="product-capabilities"', 'id="gizlilik"', `aria-label="${en.product.otherNext}"`]) {
    expect(partsAround(text), text).toBe(1);
  }
});

// `ScreensBeforeDemo` asks for the pictures before the demo gets its buttons: true only while React takes over both at once.
it("the app screens, the plan demo and the folding sections of Braavolabs are in the same part", () => {
  const html = renderToString(
    <NextIntlClientProvider locale="en" messages={en} timeZone="Europe/Istanbul">
      <ProductPage project={projects.find((p) => p.slug === "braavolabs")!} />
    </NextIntlClientProvider>,
  );
  // On a phone the sections fold when React takes them over; one that did so later would push the section a visitor has jumped to.
  const places = ["data-product-screens", 'id="ekran"', 'id="dene"', 'id="gizlilik"'].map((text) => html.indexOf(text));
  expect(places[0]).toBeGreaterThan(0);
  expect(places).toEqual([...places].sort((a, b) => a - b));
  // Neither an Activity nor a Suspense begins or ends between them.
  expect(html.slice(places[0], places[3])).not.toMatch(/<!--\/?[&$]/);
});

it("the icons of the strip give way to the page's scripts, every one of them", () => {
  const html = renderToString(
    <NextIntlClientProvider locale="en" messages={en} timeZone="Europe/Istanbul">
      <ProductPage project={projects[0]} />
    </NextIntlClientProvider>,
  );
  const strip = html.slice(html.indexOf('data-testid="project-strip"'), html.indexOf("</nav>", html.indexOf('data-testid="project-strip"')));
  const icons = strip.match(/<img [^>]*>/g) ?? [];
  expect(icons.length).toBeGreaterThan(2);
  for (const icon of icons) expect(icon).toMatch(/fetchpriority="low"/i);
});

// Left to itself the browser measures all fourteen names, each in its own script, when the phone menu is first shown.
it("the language list with names says its width instead of having every name measured", () => {
  render(<NextIntlClientProvider locale="en" messages={en} timeZone="Europe/Istanbul"><LocaleSwitcher /></NextIntlClientProvider>);
  const { classList } = screen.getByRole("combobox");
  expect(classList.contains("[field-sizing:content]")).toBe(true);
  expect(classList.contains("min-w-[170px]")).toBe(true);
});
