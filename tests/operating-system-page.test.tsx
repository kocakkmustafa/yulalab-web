import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import type { ReactElement } from "react";
import OperatingSystemPage, { generateMetadata } from "@/app/[locale]/operating-system/page";
import { EVIDENCE_LEVELS, evidenceCounts, lifecycleRows, portfolioCounts } from "@/lib/operating-system";
import { RAW_RETENTION_DAYS } from "@/lib/analytics/session-hash";
import { FORBIDDEN } from "../scripts/forbidden-patterns.mjs";

const setRequestLocale = vi.hoisted(() => vi.fn());
vi.mock("next-intl/server", () => ({ setRequestLocale }));
vi.mock("@/i18n/navigation", () => ({ Link: "a" }));
vi.mock("@/components/common/GlassSheen", () => ({ GlassSheen: () => null }));
vi.mock("@/components/common/StaggerWords", () => ({ StaggerWords: ({ text }: { text: string }) => <span>{text}</span> }));

const render = (element: ReactElement, locale: string) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={{}}>
      {element}
    </NextIntlClientProvider>,
  );
const page = async (locale: string) => render(await OperatingSystemPage({ params: Promise.resolve({ locale }) }), locale);

describe("operating-system page metadata", () => {
  it("is titled per language and canonical follows the English-root rule", async () => {
    const trMeta = await generateMetadata({ params: Promise.resolve({ locale: "tr" }) });
    const enMeta = await generateMetadata({ params: Promise.resolve({ locale: "en" }) });
    expect(trMeta.title).toBe("Nasıl çalışıyoruz");
    expect(enMeta.title).toBe("How we work");
    expect(trMeta.alternates?.canonical).toBe("/tr/operating-system");
    expect(enMeta.alternates?.canonical).toBe("/operating-system");
    const languages = enMeta.alternates?.languages as Record<string, string>;
    expect(languages["x-default"]).toBe("/operating-system");
  });
});

describe("operating-system page body", () => {
  it("pins the request locale", async () => {
    setRequestLocale.mockClear();
    await OperatingSystemPage({ params: Promise.resolve({ locale: "en" }) });
    expect(setRequestLocale).toHaveBeenCalledExactlyOnceWith("en");
  });

  it("prints the registry totals it derives, with their labels", async () => {
    const html = await page("en");
    const totals = portfolioCounts();
    expect(html).toContain(`>${totals.products}</div>`);
    expect(html).toContain(`>${totals.claims}</div>`);
    expect(html).toContain(`>${totals.screenshots}</div>`);
    expect(html).toContain("recorded claims");
    expect(html).toContain("sourced screenshots");
  });

  it("shows a claim count for every evidence level, taken from the registry", async () => {
    const html = await page("en");
    const counts = evidenceCounts();
    for (const lvl of EVIDENCE_LEVELS) {
      expect(html).toContain(lvl.labelEn);
      expect(html).toContain(`claims: <bdi>${counts[lvl.kind]}</bdi>`);
    }
  });

  it("lists every lifecycle state with its effect and substitutes the state count into the intro", async () => {
    const html = await page("en");
    const rows = lifecycleRows();
    for (const row of rows) {
      expect(html).toContain(row.labelEn);
      expect(html).toContain(row.effectEn.replace(/'/g, "&#x27;"));
      expect(html).toContain(`products: <bdi>${row.count}</bdi>`);
    }
    expect(html).toContain(`${rows.length} states, each of which mechanically changes something.`);
    expect(html).not.toContain("{lifecycleCount}");
  });

  it("fills the retention window and the scanner pattern count into the prose", async () => {
    const html = await page("en");
    expect(html).toContain(`${RAW_RETENTION_DAYS}-day retention period`);
    expect(html).toContain(`A prose scan looks for ${FORBIDDEN.length} statements`);
    expect(html).not.toContain("{RAW_RETENTION_DAYS}");
    expect(html).not.toContain("{forbiddenCount}");
  });

  it("keeps all six sections, in order, including the limitations block", async () => {
    const html = await page("en");
    const titles = [...html.matchAll(/<h2[^>]*>([^<]*)<\/h2>/g)].map((m) => m[1]);
    expect(titles).toEqual([
      "Evidence levels",
      "Product state machine",
      "Public claim policy",
      "Privacy and security",
      "The AI/human boundary",
      "Current limitations",
    ]);
  });

  it("links the limitations block to the transparency page", async () => {
    const html = await page("en");
    expect(html).toMatch(/<a[^>]* href="\/transparency"[^>]*>product transparency<\/a>/);
  });

  it("renders Turkish copy for tr and not the English heading", async () => {
    const html = await page("tr");
    expect(html).toContain("Nasıl çalışıyoruz.");
    expect(html).toContain("kayıtlı iddia");
    expect(html).not.toContain("recorded claims");
  });
});
