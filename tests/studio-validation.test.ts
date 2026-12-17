import { describe, expect, it } from "vitest";
import {
  LIMITS,
  qualificationSummary,
  validateStudioApplication,
  type StudioApplication,
} from "@/lib/studio";

const valid: StudioApplication = {
  name: "Ada",
  email: "ada@example.com",
  problem: "We need a mobile app.",
  budgetBand: "50-150k",
  timing: "now",
  decisionRole: "founder",
  locale: "en",
};

describe("validateStudioApplication", () => {
  it("accepts a complete application", () => {
    expect(validateStudioApplication(valid)).toEqual([]);
  });

  it("flags empty required text fields", () => {
    expect(validateStudioApplication({ ...valid, name: "  ", email: "", problem: " " })).toEqual([
      "name",
      "email",
      "problem",
    ]);
  });

  it("rejects a malformed email and an over-long one separately", () => {
    expect(validateStudioApplication({ ...valid, email: "no-at-sign" })).toEqual(["email"]);
    const longEmail = `${"a".repeat(LIMITS.email)}@x.io`;
    expect(validateStudioApplication({ ...valid, email: longEmail })).toEqual(["email-long"]);
  });

  it("measures length limits on name, company and problem", () => {
    const errors = validateStudioApplication({
      ...valid,
      name: "n".repeat(LIMITS.name + 1),
      company: "c".repeat(LIMITS.company + 1),
      problem: "p".repeat(LIMITS.message + 1),
    });
    expect(errors).toEqual(["name-long", "problem-long", "company-long"]);
  });

  it("checks the composed message and de-duplicates the code", () => {
    const composed = "m".repeat(LIMITS.message + 1);
    expect(validateStudioApplication(valid, { composedMessage: composed })).toEqual(["problem-long"]);
    expect(
      validateStudioApplication(
        { ...valid, problem: "p".repeat(LIMITS.message + 1) },
        { composedMessage: composed },
      ),
    ).toEqual(["problem-long"]);
  });

  it("rejects values outside the closed choice sets", () => {
    const bad = {
      ...valid,
      budgetBand: "free",
      timing: "yesterday",
      decisionRole: "intern",
      locale: "de",
    } as unknown as StudioApplication;
    expect(validateStudioApplication(bad)).toEqual(["budgetBand", "timing", "decisionRole", "locale"]);
  });
});

describe("qualificationSummary", () => {
  it("renders the labels the applicant saw, per locale", () => {
    expect(qualificationSummary(valid, "en").split("\n")).toEqual([
      "Budget band: A mid-sized project budget",
      expect.stringMatching(/^Timing: /),
      expect.stringMatching(/^.+: .+$/),
    ]);
    expect(qualificationSummary(valid, "tr")).toContain("Ayrılan bütçe aralığı: Orta ölçekli bir proje bütçesi");
  });

  it("falls back to the raw value for an unknown option", () => {
    const odd = { ...valid, budgetBand: "mystery" } as unknown as StudioApplication;
    expect(qualificationSummary(odd, "en").split("\n")[0]).toBe("Budget band: mystery");
  });
});
