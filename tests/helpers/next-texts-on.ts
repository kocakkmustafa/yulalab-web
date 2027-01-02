import { vi } from "vitest";
import { LEGAL_COMPANY_CHOICES, LEGAL_COMPANY_NAMES, LEGAL_RECIPIENT_NAMES } from "@/data/legal-recipients";
import { LEGAL_STEP_AFTER, LEGAL_STEP_NAMES, LEGAL_STEP_PARTS, type LegalStep, type LegalStepParts } from "@/data/legal-steps";
import { MAIL_PROVIDER } from "@/data/mail-provider-switch";
import { TERMS_NOTICE_DAYS } from "@/data/terms-starts";
import { SUPPORTED_LOCALES } from "@/i18n/locales";

/** YL-MOVE1: the next legal texts on, as on their first day, with made-up facts. Import the page after it; `nextTextsReset` afterwards. */
export const FIRST = "2099-01-05";
const every = <T,>(list: readonly string[], value: T) => Object.fromEntries(list.map((name) => [name, value]));

/** Every part of a step from the day of that step. */
export const partsOf = (steps: Readonly<Partial<Record<LegalStep, string | null>>>): LegalStepParts =>
  Object.fromEntries(Object.entries(LEGAL_STEP_PARTS).map(([name, days]) => [name, every(Object.keys(days), steps[name as LegalStep] ?? null)]));

/** `dated`: steps that have their day, the first day, too. */
export function nextTextsOn(dated: readonly string[] = []): void {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(`${FIRST}T12:00:00Z`) });
  vi.doMock("@/data/privacy-notice-switch", () => ({ PRIVACY_NOTICE_LIVE: true, NEXT_NOTICE_VERSION: FIRST }));
  vi.doMock("@/data/legal-recipients", () => ({
    LEGAL_COMPANY_CHOICES, LEGAL_COMPANY_NAMES, LEGAL_COMPANIES: { mailSender: MAIL_PROVIDER === "google" ? "ireland" : "usa", mailbox: "ireland" }, LEGAL_RECIPIENT_NAMES, LEGAL_RECIPIENTS: every(LEGAL_RECIPIENT_NAMES, FIRST),
  }));
  vi.doMock("@/data/legal-places", () => ({ LEGAL_PLACES: { line1: Object.fromEntries(SUPPORTED_LOCALES.map((locale) => [locale, `Made-up place ${locale.replace(/[^A-Za-z]/g, "")}`])) } }));
  const steps = { ...every(LEGAL_STEP_NAMES, null), ...every(dated, FIRST) };
  vi.doMock("@/data/legal-steps", () => ({ LEGAL_STEP_AFTER, LEGAL_STEP_NAMES, LEGAL_STEP_PARTS: partsOf(steps), LEGAL_STEPS: steps, LEGAL_TEXT_DAY: FIRST }));
  vi.doMock("@/data/terms-starts", () => ({ TERMS_NOTICE_DAYS, TERMS_STARTS: [{ day: FIRST, told: FIRST, from: "2099-02-10" }] }));
}

export function nextTextsReset(): void {
  for (const name of ["privacy-notice-switch", "legal-recipients", "legal-places", "legal-steps", "terms-starts"]) vi.doUnmock(`@/data/${name}`);
  vi.resetModules();
  vi.useRealTimers();
}
