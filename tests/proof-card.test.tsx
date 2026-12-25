// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ProofCard } from "@/components/common/ProofCard";
import { publicRegistry } from "@/data/public-registry";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { validateRegistry } from "@/lib/public-registry";

afterEach(cleanup);

const claim = {
  id: "c1",
  statementTr: "Top-3 doğruluk ~%61",
  statementEn: "Top-3 accuracy ~61%",
  evidenceKind: "measured" as const,
  source: "https://burunfark.com/model-performance",
  scopeTr: "walk-forward, 2026-07-23",
  scopeEn: "walk-forward, 2026-07-23",
  owner: "Burun Farkı",
  verifiedAt: "2026-07-23",
  expiresAt: "2026-08-22",
};

/** WEB-180-B: the card is frozen static HTML, so it carries only the evidence kind and the verification date. */
describe("a claim card", () => {
  it("shows the evidence kind and the verification date, in English and Turkish", () => {
    const en = render(<ProofCard claim={claim} locale="en" />);
    expect(screen.getByText("measured")).toBeTruthy();
    expect(en.container.textContent).toContain("verified 2026-07-23");
    cleanup();
    const tr = render(<ProofCard claim={claim} locale="tr" />);
    expect(tr.container.textContent).toContain("doğrulama 2026-07-23");
  });

  it("never carries the statement, the figure, the scope, a source link or a re-verification marker", () => {
    for (const locale of ["en", "tr"] as const) {
      const { container } = render(<ProofCard claim={claim} locale={locale} />);
      const text = container.textContent ?? "";
      expect(text).not.toContain("61");
      expect(text).not.toContain("walk-forward");
      expect(text).not.toMatch(/re-verification|yeniden doğrulanmalı/i);
      expect(screen.queryByRole("link")).toBeNull();
      cleanup();
    }
  });

  it("names its subject above the stamp, in the words of the page's language, and claims nothing with it", () => {
    const claims = publicRegistry.flatMap((record) => record.claims);
    expect(claims).toHaveLength(4);
    for (const one of claims) {
      const lines = SUPPORTED_LOCALES.map((locale) => {
        const { container } = render(<ProofCard claim={one} locale={locale} />);
        const [subject, stamp] = Array.from(container.querySelector("li")!.children, (part) => part.textContent ?? "");
        cleanup();
        expect(stamp, locale).toContain(one.verifiedAt);
        expect(subject, locale).not.toMatch(/\p{N}/u);
        for (const said of [one.statementTr, one.statementEn, one.scopeTr, one.scopeEn]) expect(subject, locale).not.toContain(said);
        return subject;
      });
      // A language without words of its own would show the English ones.
      expect(new Set(lines).size, one.id).toBe(SUPPORTED_LOCALES.length);
      expect([lines[SUPPORTED_LOCALES.indexOf("tr")], lines[SUPPORTED_LOCALES.indexOf("en")]]).toEqual([one.subjectTr, one.subjectEn]);
    }
  });

  it("the registry refuses a subject in one language only, or with a figure that can go stale", () => {
    const [first, ...rest] = publicRegistry;
    const errors = (change: object) => validateRegistry([{ ...first, claims: [{ ...first.claims[0], ...change }] }, ...rest]);
    expect(errors({})).toEqual([]);
    expect(errors({ subjectEn: undefined }).join()).toContain("both or neither");
    expect(errors({ subjectEn: "Subject: 9 types" }).join()).toContain("figure in its subject");
  });

  it("is identical whatever the clock says", () => {
    const html = (iso: string) => {
      const real = Date.now;
      Date.now = () => new Date(iso).getTime();
      try {
        return render(<ProofCard claim={claim} locale="en" />).container.innerHTML;
      } finally {
        Date.now = real;
        cleanup();
      }
    };
    expect(html("2026-07-24T00:00:00Z")).toBe(html("2031-07-24T00:00:00Z"));
  });
});
