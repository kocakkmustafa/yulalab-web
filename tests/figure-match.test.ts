import { describe, expect, it } from "vitest";
import {
  assertsFigure,
  figureDigits,
  figureTokens,
  figureTokensWithDates,
  registryFigure,
  spelledMagnitudes,
  stripLabelTokens,
  withoutDates,
} from "@/lib/figure-match";

describe("registryFigure / assertsFigure", () => {
  const claim = { figures: ["AES-256", "~%61"] };

  it("returns the registry's own spelling when case differs", () => {
    expect(registryFigure(claim, "aes-256")).toBe("AES-256");
    expect(registryFigure(claim, "  AES-256 ")).toBe("AES-256");
  });

  it("falls back to the given value when undeclared or claim missing", () => {
    expect(registryFigure(claim, "~%6")).toBe("~%6");
    expect(registryFigure(undefined, "x")).toBe("x");
    expect(registryFigure({}, "x")).toBe("x");
  });

  it("asserts only exact (case-insensitive) matches, never substrings", () => {
    expect(assertsFigure(claim, "aes-256")).toBe(true);
    expect(assertsFigure(claim, "~%6")).toBe(false);
    expect(assertsFigure(claim, "~%61")).toBe(true);
    expect(assertsFigure({}, "1")).toBe(false);
  });
});

describe("digit scanning", () => {
  it("removes ISO dates and standalone years but keeps other quantities", () => {
    expect(withoutDates("on 2026-08-19 we saw 19")).not.toContain("2026");
    expect(figureTokens("on 2026-08-19 we saw 19")).toEqual(["19"]);
    expect(figureTokens("the 2026 rebuild")).toEqual([]);
    expect(figureTokens("5000 users")).toEqual(["5000"]);
  });

  it("collapses separators inside a number", () => {
    expect(figureTokens("1,234.5 and 2 000")).toEqual(["12345", "2", "000"]);
  });

  it("figureTokensWithDates keeps dates as digit runs", () => {
    expect(figureTokensWithDates("Top-3 on 2026-08-19")).toEqual(["3", "2026", "08", "19"]);
    expect(figureTokensWithDates("no digits")).toEqual([]);
  });

  it("figureDigits strips non-digits", () => {
    expect(figureDigits("~%61.5")).toBe("615");
    expect(figureDigits("none")).toBe("");
  });
});

describe("spelledMagnitudes", () => {
  it("finds whole words in English, case-insensitively", () => {
    expect(spelledMagnitudes("Revenue TRIPLED", "en")).toEqual(["tripled"]);
    expect(spelledMagnitudes("ninety percent", "en")).toEqual(["ninety", "percent"]);
  });

  it("does not fire inside longer words or on ordinary article/preposition", () => {
    expect(spelledMagnitudes("a one-off tenant on stage", "en")).toEqual([]);
    expect(spelledMagnitudes("contented", "en")).toEqual([]);
  });

  it("finds multi-word phrases", () => {
    expect(spelledMagnitudes("cut in half by a third", "en")).toEqual(["in half", "by a third"]);
    expect(spelledMagnitudes("an order of magnitude", "en")).toContain("order of magnitude");
  });

  it("handles Turkish words, phrases and avoids prefix false positives", () => {
    expect(spelledMagnitudes("yüzde doksan", "tr")).toEqual(["doksan", "yüzde"]);
    expect(spelledMagnitudes("yarısına indi", "tr")).toEqual(["yarısına"]);
    expect(spelledMagnitudes("ondan sonra Ondalık", "tr")).toEqual([]);
  });
});

describe("stripLabelTokens", () => {
  it("removes identifier-shaped tokens", () => {
    expect(stripLabelTokens("Top-3 accuracy with AES-256 and R_69")).toBe(
      "  accuracy with   and  ",
    );
  });

  it("keeps measurements: bare numbers and percentages", () => {
    expect(stripLabelTokens("rose to 95")).toBe("rose to 95");
    expect(stripLabelTokens("accuracy-95%")).toBe("accuracy-95%");
    expect(stripLabelTokens("accuracy-95 %")).toBe("accuracy-95 %");
  });
});
