import { describe, expect, it } from "vitest";
import {
  validateCaseStudy,
  validateCaseStudies,
  publishableCaseStudies,
  type CaseStudy,
} from "@/lib/case-studies";
import { publicRegistry as realRegistry } from "@/data/public-registry";
import { FIXTURE_ACCURACY_CLAIM_ID, FIXTURE_ACCURACY_RECORD } from "./fixtures/withdrawn-bf-stats";

// WEB-075 slice 4: a malformed case (fields absent, not merely blank) must be
// refused with a message, never throw and never pass.
const registry = [...realRegistry, FIXTURE_ACCURACY_RECORD];

function good(): CaseStudy {
  return {
    slug: "fixture-case", productSlug: FIXTURE_ACCURACY_RECORD.slug,
    titleTr: "Fixture vakası", titleEn: "Fixture case",
    permission: { kind: "self-owned", grantedBy: "Yula Lab", grantedAt: "2026-08-01", scopeTr: "Kapsam.", scopeEn: "Scope." },
    baselineTr: "Başlangıç.", baselineEn: "Start.", constraintTr: "Kısıt.", constraintEn: "Constraint.",
    decisions: [{ date: "2026-07-01", summaryTr: "Karar.", summaryEn: "Decision." }],
    artifacts: [{ kind: "code", labelTr: "Doğrulayıcı", labelEn: "Validator", source: "src/lib/public-registry.ts" }],
    outcome: { claimId: FIXTURE_ACCURACY_CLAIM_ID, figure: "~%62", metricTr: "Top-3 doğruluğu", metricEn: "Top-3 accuracy" },
    failureTr: "Başarısız.", failureEn: "Failed.", changedAfterTr: "Değişti.", changedAfterEn: "Changed.",
    verifiedAt: "2026-08-01", expiresAt: "2026-11-01",
  };
}

/** Delete a field the types say is required, as hand-written data can. */
function without(...keys: string[]): CaseStudy {
  const c = good() as unknown as Record<string, unknown>;
  for (const k of keys) delete c[k];
  return c as unknown as CaseStudy;
}
const errorsOf = (c: CaseStudy) => validateCaseStudy(c, registry);
const some = (errors: string[], fragment: string) => errors.some((e) => e.includes(fragment));

describe("malformed case studies are refused, not crashed on", () => {
  it("a case with no slug and no titles is named '<no slug>' and fails on slug and both titles", () => {
    const errors = errorsOf(without("slug", "titleTr", "titleEn"));
    expect(errors[0]).toBe("case study missing slug");
    expect(some(errors, "<no slug>: title missing (tr)")).toBe(true);
    expect(some(errors, "<no slug>: title missing (en)")).toBe(true);
  });

  it("an unknown product is reported once, and its outcome cannot resolve a claim", () => {
    const c = good();
    c.productSlug = "no-such-product";
    const errors = errorsOf(c);
    expect(some(errors, 'productSlug "no-such-product" is not in the public registry')).toBe(true);
    expect(some(errors, "is not a claim of product")).toBe(true);
  });

  it("a permission without grantedBy and with a non-canonical date reports both", () => {
    const c = good();
    c.permission = { ...c.permission, grantedBy: " ", grantedAt: "1 Ağustos" };
    const errors = errorsOf(c);
    expect(some(errors, "permission missing grantedBy")).toBe(true);
    expect(some(errors, "permission grantedAt must be a canonical YYYY-MM-DD date")).toBe(true);
  });

  it("a permission with no grantedAt at all is not canonical either", () => {
    const c = good();
    delete (c.permission as unknown as Record<string, unknown>).grantedAt;
    expect(some(errorsOf(c), "permission grantedAt must be a canonical")).toBe(true);
  });

  it("self-owned permission credited to another party must use written-third-party", () => {
    const c = good();
    c.permission = { ...c.permission, grantedBy: "Yula Lab & Acme" };
    expect(some(errorsOf(c), "must use written-third-party")).toBe(true);
  });

  it("a third-party permission without a grant reference is refused; with one it passes", () => {
    const c = good();
    c.permission = { ...c.permission, kind: "written-third-party", grantedBy: "Acme" };
    expect(some(errorsOf(c), "needs grantReference")).toBe(true);
    c.permission = { ...c.permission, grantReference: "ACME-2026-17" };
    expect(errorsOf(c)).toEqual([]);
  });

  it("a case whose decisions and artifacts are absent (not just empty) is refused", () => {
    const errors = errorsOf(without("decisions", "artifacts"));
    expect(some(errors, "decision log is empty")).toBe(true);
    expect(some(errors, "no artifact")).toBe(true);
  });

  it("a decision with a bad date and blank text is refused by position", () => {
    const c = good();
    c.decisions = [good().decisions[0], { date: "tomorrow", summaryTr: "", summaryEn: "" }];
    const errors = errorsOf(c);
    expect(some(errors, "decision 2 needs a canonical YYYY-MM-DD date")).toBe(true);
    expect(some(errors, "decision 2 summary missing (tr)")).toBe(true);
    expect(some(errors, "decision 1")).toBe(false);
  });

  it("an artifact with no source is named by its label, or by its kind when it has none", () => {
    const c = good();
    c.artifacts = [
      { kind: "commit", labelTr: "Değişiklik", labelEn: "Change", source: "" },
      { kind: "document", labelTr: "", labelEn: "", source: "docs/x.md" },
    ];
    const errors = errorsOf(c);
    expect(some(errors, 'artifact "Değişiklik" has no source')).toBe(true);
    expect(some(errors, "artifact document label missing (tr)")).toBe(true);
  });

  it("an artifact lacking a source entirely is called out by its kind when the label is blank", () => {
    const c = good();
    c.artifacts = [{ kind: "screenshot", labelTr: "", labelEn: "Shot" } as unknown as CaseStudy["artifacts"][number]];
    expect(some(errorsOf(c), 'artifact "screenshot" has no source')).toBe(true);
  });

  it("an outcome whose figure is not one the claim declares is refused", () => {
    const c = good();
    c.outcome = { ...c.outcome, figure: "%99" };
    expect(some(errorsOf(c), "is not one of claim")).toBe(true);
  });

  it("a metric label that carries its own number or a magnitude word is refused in each language", () => {
    const c = good();
    c.outcome = { ...c.outcome, metricTr: "Yüzde 95 doğruluk", metricEn: "Nearly all correct, 95 of 100" };
    const errors = errorsOf(c);
    expect(some(errors, "outcome metric (tr) contains the number")).toBe(true);
    expect(some(errors, "outcome metric (en) contains the number")).toBe(true);
  });

  it("a number in the title or in 'changed after' is read as a claim and refused", () => {
    const c = good();
    c.titleEn = "We cut errors by 40%";
    c.changedAfterTr = "Hatalar %40 azaldı";
    const errors = errorsOf(c);
    expect(some(errors, "title (en) states the number")).toBe(true);
    expect(some(errors, "changedAfter (tr) states the number")).toBe(true);
  });

  it("an ordinary year in the title is prose, not a claim", () => {
    const c = good();
    c.titleEn = "The 2026 rebuild";
    expect(errorsOf(c)).toEqual([]);
  });

  it("verifiedAt after expiresAt, an unparseable expiresAt, and a grant after verification each fail", () => {
    const c = good();
    c.expiresAt = "2026-07-01"; // not after verifiedAt 2026-08-01
    expect(some(errorsOf(c), "expiresAt must be after verifiedAt")).toBe(true);
    const d = good();
    d.expiresAt = "soon";
    expect(some(errorsOf(d), "expiresAt must be a canonical")).toBe(true);
    const e = good();
    e.permission = { ...e.permission, grantedAt: "2026-09-01" };
    expect(some(errorsOf(e), "grantedAt is after verifiedAt")).toBe(true);
  });

  it("a case with no validity dates at all reports both and skips the ordering checks", () => {
    const errors = errorsOf(without("verifiedAt", "expiresAt"));
    expect(some(errors, "verifiedAt must be a canonical")).toBe(true);
    expect(some(errors, "expiresAt must be a canonical")).toBe(true);
    expect(some(errors, "must be after")).toBe(false);
  });
});

describe("validateCaseStudies and publishableCaseStudies on bad input", () => {
  it("flags a duplicate slug once, and still validates both copies", () => {
    const bad = good();
    bad.baselineTr = "";
    const errors = validateCaseStudies([good(), bad], registry);
    expect(errors.filter((e) => e.startsWith("duplicate case-study slug"))).toHaveLength(1);
    expect(some(errors, "baseline missing (tr)")).toBe(true);
  });

  it("a case whose outcome is absent is not publishable and does not throw", () => {
    expect(publishableCaseStudies([without("outcome")], registry, new Date("2026-09-01"))).toEqual([]);
  });
});
