import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SUPPORTED_LOCALES } from "@/i18n/locales";

/**
 * YL-024: every form error that the form follows with the bare e-mail address ends in a colon, in all 14
 * languages. The key lists are read from the components, so a key that starts to print an address (or a new
 * error key) is caught here and not by a reader looking at "...or email support. support@yulalab.com".
 */
const ROOT = path.resolve(import.meta.dirname, "..");
const read = (f: string) => readFileSync(path.join(ROOT, f), "utf8");
const messages = (locale: string) =>
  JSON.parse(read(`messages/${locale}.json`)) as {
    leadForm: { errors: Record<string, string> };
    studio: { form: { errors: Record<string, string> } };
    altcha: { refused: string };
  };

const lead = read("src/components/contact/LeadForm.tsx");
const studio = read("src/components/studio/StudioApplication.tsx");
const FIELD = [...(/const FIELD_ERRORS = new Set\(\[([^\]]+)\]/.exec(lead)![1].matchAll(/"([^"]+)"/g))].map((m) => m[1]);
const NEEDS = [...(/const NEEDS_ADDRESS = new Set\(\[([^\]]+)\]/.exec(studio)![1].matchAll(/"([^"]+)"/g))].map((m) => m[1]);
const COLON = /[:：]$/;

describe("which keys print an address", () => {
  it("is read from the components", () => {
    expect(FIELD).toEqual(["name", "email", "message", "consent", "tooLarge"]);
    expect(NEEDS).toEqual(["rate", "closed", "server", "challenge", "uncertain"]);
  });
});

describe.each(SUPPORTED_LOCALES)("%s", (locale) => {
  const m = messages(locale);
  it("contact form: every error but the field errors ends in a colon", () => {
    const keys = Object.keys(m.leadForm.errors).filter((k) => !FIELD.includes(k));
    expect(keys.sort()).toEqual(["closed", "generic", "offline", "rateLimited", "unavailable", "uncertain"]);
    for (const k of keys) expect(m.leadForm.errors[k], `${locale} leadForm.errors.${k}`).toMatch(COLON);
    for (const k of FIELD) expect(m.leadForm.errors[k], `${locale} ${k} is a field error: no address follows`).not.toMatch(COLON);
  });
  it("studio form: every key that prints an address ends in a colon (challenge has its own text)", () => {
    for (const k of NEEDS.filter((k) => k !== "challenge")) {
      expect(m.studio.form.errors[k], `${locale} studio.form.errors.${k}`).toMatch(COLON);
    }
  });
  it("the challenge text (altcha.refused) ends in a colon too, and the studio field errors do not", () => {
    expect(m.altcha.refused, `${locale} altcha.refused`).toMatch(COLON);
    for (const [k, v] of Object.entries(m.studio.form.errors as Record<string, string>)) {
      if (!NEEDS.includes(k)) expect(v, `${locale} studio.form.errors.${k} is a field error`).not.toMatch(COLON);
    }
  });
  it("uncertain texts are longer than a plain refusal (they carry three facts) and the two forms differ", () => {
    const l = m.leadForm.errors.uncertain;
    const s = m.studio.form.errors.uncertain;
    expect(l.length).toBeGreaterThan(m.leadForm.errors.generic.length + 30);
    expect(s.length).toBeGreaterThan(m.studio.form.errors.server.length + 30);
    expect(l).not.toBe(s);
  });
});
