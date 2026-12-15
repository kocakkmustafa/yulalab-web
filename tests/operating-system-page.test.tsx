import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import type { ReactElement } from "react";
import OperatingSystemPage, { generateMetadata } from "@/app/[locale]/operating-system/page";
import { EVIDENCE_LEVELS, evidenceCounts, lifecycleRows, portfolioCounts } from "@/lib/operating-system";
import { RAW_RETENTION_DAYS } from "@/lib/analytics/session-hash";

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
  it("is titled per language and canonical follows the Turkish-root rule", async () => {
    const trMeta = await generateMetadata({ params: Promise.resolve({ locale: "tr" }) });
    const enMeta = await generateMetadata({ params: Promise.resolve({ locale: "en" }) });
    expect(trMeta.title).toBe("Nasıl çalışıyoruz");
    expect(enMeta.title).toBe("How we work");
    expect(trMeta.alternates?.canonical).toBe("/operating-system");
    expect(enMeta.alternates?.canonical).toBe("/en/operating-system");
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
    }
    expect(html).toContain(`${rows.length} states, each of which mechanically changes something.`);
    expect(html).not.toContain("{lifecycleCount}");
  });

  it("fills the retention window and the scanner pattern count into the prose", async () => {
    const html = await page("en");
    expect(html).toContain(`${RAW_RETENTION_DAYS}-day retention period`);
    expect(html).toMatch(/a prose scan looks for \d+ statements/i);
    expect(html).not.toContain("{RAW_RETENTION_DAYS}");
    expect(html).not.toContain("{forbiddenCount}");
  });

  it("renders Turkish copy for tr and not the English heading", async () => {
    const html = await page("tr");
    expect(html).toContain("Nasıl çalışıyoruz.");
    expect(html).toContain("kayıtlı iddia");
    expect(html).not.toContain("recorded claims");
  });
});
