// @vitest-environment jsdom
import type { ComponentProps, ReactNode } from "react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { ProductPage } from "@/components/projects/ProductPage";
import { buildStructuredData } from "@/components/common/JsonLd";
import { OSTINATO_COUNTS } from "@/data/ostinato-counts";
import { projects } from "@/data/projects";
import { SUPPORTED_LOCALES, type Locale } from "@/i18n/locales";

vi.mock("@/i18n/navigation", () => ({
  Link: (props: ComponentProps<"a">) => <a {...props} />,
}));
vi.mock("@/components/common/Reveal", () => ({
  Reveal: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/components/common/TrackView", () => ({ TrackView: () => null }));
vi.mock("@/components/common/GlassSheen", () => ({ GlassSheen: () => null }));

afterEach(cleanup);

// WEB-173: render guard. The pure-text guard (ostinato-lesson-counts-guard) only covers `text()`;
// this one covers what ships: the Ostinato product page in all 14 locales and the JSON-LD output.
// Removing the fillOstinatoCounts call in ProductPage or in JsonLd leaves `{gtrLessons}` etc. in
// the output and turns these tests red.
const LEFTOVER = /\{(gtrLessons|earLessons|totalLessons)\}/;
const ostinato = projects.find((p) => p.slug === "ostinato")!;
const messagesFor = (locale: string): Record<string, unknown> =>
  JSON.parse(readFileSync(join(process.cwd(), "messages", `${locale}.json`), "utf8")) as Record<string, unknown>;

describe("Ostinato product page: no unfilled lesson-count placeholder", () => {
  it.each([...SUPPORTED_LOCALES])("%s: rendered page has none and states the copy's numbers", (locale) => {
    const { container } = render(
      <NextIntlClientProvider locale={locale as Locale} messages={messagesFor(locale)} timeZone="Europe/Istanbul">
        <ProductPage project={ostinato} />
      </NextIntlClientProvider>,
    );
    const visible = container.textContent ?? "";
    expect(visible, locale).not.toMatch(LEFTOVER);
    expect(container.innerHTML, locale).not.toMatch(LEFTOVER);
    for (const n of [OSTINATO_COUNTS.gtrLessons, OSTINATO_COUNTS.earLessons, OSTINATO_COUNTS.totalLessons]) {
      expect(visible, `${locale}: ${n}`).toContain(String(n));
    }
  });
});

describe("JSON-LD: no unfilled lesson-count placeholder", () => {
  it("the structured data has none and the Ostinato description carries the total", () => {
    const json = JSON.stringify(buildStructuredData(new Date("2026-12-12T00:00:00Z")));
    expect(json).not.toMatch(LEFTOVER);
    expect(json).toContain(`${OSTINATO_COUNTS.totalLessons} lessons`);
  });
});
