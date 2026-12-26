import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import NoteArticlePage from "@/app/[locale]/notes/[slug]/page";
import { SourceStamp } from "@/components/common/SourceStamp";
import { StatCards } from "@/components/projects/StatCards";
import { articleNotes } from "@/data/notes";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { keepDates } from "@/lib/locale-format";
import { publicRegistry as products } from "@/data/public-registry";
import { toExperienceClaims } from "@/lib/experience-claims";
import ar from "../messages/ar.json";

vi.mock("next-intl/server", () => ({ setRequestLocale: () => {} }));
vi.mock("@/i18n/navigation", () => ({ Link: "a" }));
vi.mock("@/components/common/GlassSheen", () => ({ GlassSheen: () => null }));
vi.mock("@/components/common/StaggerWords", () => ({ StaggerWords: ({ text }: { text: string }) => <span>{text}</span> }));

/**
 * After an Arabic letter the browser turns the three parts of 2026-11-14 around. A date keeps its order inside `<time>`
 * (globals.css isolates it) or between the two signs of `keepDates`. Returns every date that has neither.
 */
const loose = (html: string) =>
  [...html.replace(/<time[^>]*>[^<]*<\/time>/g, "").replace(/<[^>]+>/g, "|").matchAll(/(\u2066?)(\d{4}-\d{2}-\d{2})(\u2069?)/g)]
    .filter(([, before, , after]) => !before || !after)
    .map(([, , date]) => date);

describe("dates in Arabic", () => {
  it("keepDates holds a date together in Arabic and leaves the other languages alone", () => {
    expect(keepDates("في 2026-11-14.", "ar")).toBe("في \u20662026-11-14\u2069.");
    expect(keepDates("2026-11-14 / 2027-01-13", "ar")).toBe("\u20662026-11-14\u2069 / \u20662027-01-13\u2069");
    for (const locale of SUPPORTED_LOCALES.filter((l) => l !== "ar")) expect(keepDates("am 2026-11-14.", locale)).toBe("am 2026-11-14.");
  });

  it("the stamp of a source, with an open and with a closed window", () => {
    const html = renderToStaticMarkup(<SourceStamp evidenceKind="source-code-verified" verifiedAt="2026-11-14" expiredOn="2027-01-13" source="" locale="ar" />);
    expect(html).toContain("2026-11-14");
    expect(html).toContain("2027-01-13");
    expect(loose(html)).toEqual([]);
  });

  it("the date below a figure on a product page", () => {
    const record = products.find((p) => p.slug === "lifeos")!;
    const claim = record.claims[0];
    const html = renderToStaticMarkup(
      <StatCards
        slug="lifeos"
        stats={[{ value: "AES-256", label: { tr: "a", en: "a" }, claimId: claim.id }]}
        record={record}
        locale="ar"
        now={new Date(`${claim.verifiedAt}T12:00:00Z`)}
        labels={{ verified: "تم التحقق", needsReverification: "x" }}
      />,
    );
    expect(html).toContain(claim.verifiedAt);
    expect(loose(html)).toEqual([]);
  });

  it("every note, its paragraphs and its sources", async () => {
    for (const note of articleNotes) {
      const page = await NoteArticlePage({ params: Promise.resolve({ locale: "ar", slug: note.slug }) });
      const html = renderToStaticMarkup(<NextIntlClientProvider locale="ar" messages={ar} timeZone="UTC">{page}</NextIntlClientProvider>);
      // A source's address stands in <code>, which the stylesheet isolates as well.
      expect(loose(html.replace(/<code[^>]*>[^<]*<\/code>/g, "")), note.slug).toEqual([]);
    }
  });

  it("the claims the home page receives", () => {
    const now = new Date("2026-12-26T12:00:00Z");
    const claims = products.flatMap((record) => toExperienceClaims(record, "ar", now));
    expect(claims.some((claim) => /\d{4}-\d{2}-\d{2}/.test(claim.statement + claim.scope))).toBe(true);
    expect(claims.flatMap((claim) => loose(`${claim.statement} ${claim.scope}`))).toEqual([]);
  });
});
