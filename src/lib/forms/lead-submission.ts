import { isLocale, type Locale } from "@/i18n/locales";
import { isProcessLocale, type ProcessLocale, processLocaleFor } from "@/i18n/process-locale";
import type { StudioApplication } from "@/lib/studio";

/** A UX deadline, not proof that the server rejected or rolled back a write. */
export const LEAD_SUBMISSION_TIMEOUT_MS = 15_000;

export type LeadSubmissionResult =
  | { kind: "accepted"; receiptId: string }
  | { kind: "rejected"; status: number; error?: string; contact?: string }
  | { kind: "uncertain" };

const MAIL_SHAPE = /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/;

/**
 * The address the server names in a refusal (`contact`), if it looks like one.
 * It ends up in a `mailto:` link, so anything else is dropped rather than shown.
 */
export function readContact(body: Record<string, unknown> | null): string | undefined {
  const value = body?.contact;
  return typeof value === "string" && value.length <= 254 && MAIL_SHAPE.test(value) ? value : undefined;
}

/** The forms open in every page language (YL-066): the page language is stored beside the process language. */
export function supportsLeadIntake(locale: unknown): locale is Locale {
  return isLocale(locale);
}

/** What a form on this page says about language: how the record is handled, and which page the person read. */
export function leadLanguages(page: Locale): { locale: ProcessLocale; displayLocale: Locale } {
  return { locale: processLocaleFor(page), displayLocale: page };
}

/**
 * Stable business data, independent of translated labels and UI language.
 * Explicitly identify the coarse enum codes so they are never mistaken for
 * a price, currency amount, or numeric answer shown to the applicant.
 */
export function studioLeadMessage(
  application: Pick<StudioApplication, "problem" | "budgetBand" | "timing" | "decisionRole">,
): string {
  return [
    "Studio application v1 — qualification codes, not currency amounts",
    `budgetBand=${application.budgetBand}`,
    `timing=${application.timing}`,
    `decisionRole=${application.decisionRole}`,
    "",
    application.problem.trim(),
  ].join("\n");
}

/**
 * The 503 bodies the route sends before it opens the database: nothing was
 * stored. `storage_unavailable` is NOT here, it also covers a failed COMMIT.
 */
const DEFINITE_503 = new Set([
  "not_accepting_submissions",
  "studio_not_accepting_submissions",
  "challenge_unavailable",
]);

/**
 * Bound both fetch and response-body reading, including adapters that do not
 * settle their promise on abort. A lost/invalid response remains uncertain:
 * retry uses the same business content and the server's deduplication rule.
 */
export async function submitLead(
  payload: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<LeadSubmissionResult> {
  // The server refuses any other value; nothing is sent then.
  if (!isProcessLocale(payload.locale)) {
    return { kind: "rejected", status: 503, error: "not_accepting_submissions" };
  }
  if (signal?.aborted) return { kind: "uncertain" };

  const controller = new AbortController();
  let interrupt!: () => void;
  const interrupted = new Promise<LeadSubmissionResult>((resolve) => {
    interrupt = () => {
      resolve({ kind: "uncertain" });
      controller.abort();
    };
  });
  const deadline = setTimeout(interrupt, LEAD_SUBMISSION_TIMEOUT_MS);
  signal?.addEventListener("abort", interrupt, { once: true });

  const request = (async (): Promise<LeadSubmissionResult> => {
    try {
      const response = await fetch("/api/leads", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      const json: unknown = await response.json();
      const body = json && typeof json === "object" && !Array.isArray(json)
        ? json as Record<string, unknown>
        : null;
      if (response.status === 201) {
        const receiptId = typeof body?.receiptId === "string" ? body.receiptId.trim() : "";
        return receiptId ? { kind: "accepted", receiptId } : { kind: "uncertain" };
      }
      // Another 2xx status is not the API's durable-acceptance contract.
      if (response.ok) return { kind: "uncertain" };
      const error = typeof body?.error === "string" ? body.error : undefined;
      // A storage/COMMIT failure response cannot establish that no write
      // happened. Only the explicit nothing-was-stored answers are a definite
      // rejection at 5xx; preserve the draft and reconcile other outcomes.
      if (response.status >= 500 && !(
        response.status === 503 && error !== undefined && DEFINITE_503.has(error)
      )) return { kind: "uncertain" };
      return {
        kind: "rejected",
        status: response.status,
        error,
        contact: readContact(body),
      };
    } catch {
      return { kind: "uncertain" };
    }
  })();

  try {
    return await Promise.race([request, interrupted]);
  } finally {
    clearTimeout(deadline);
    signal?.removeEventListener("abort", interrupt);
  }
}
