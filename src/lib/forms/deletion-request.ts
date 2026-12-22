import { isLocale } from "@/i18n/locales";
import { processLocaleFor } from "@/i18n/process-locale";
import { readContact } from "@/lib/forms/lead-submission";

/** Products whose delete-account page offers the online request (Ostinato uses the Motion page). */
export const DELETION_PRODUCTS = ["lifeos", "motion"] as const;
export type DeletionProduct = (typeof DELETION_PRODUCTS)[number];

/** A UX deadline, not proof that the server rejected or rolled back a write. */
export const DELETION_REQUEST_TIMEOUT_MS = 15_000;

export type DeletionRequestResult =
  | { kind: "accepted" }
  | { kind: "rejected"; status: number; error?: string; contact?: string }
  | { kind: "uncertain" };

/**
 * `locale` is the page language; the request carries the process language, the
 * one the verification email arrives in. When the two differ the form says so.
 * The page language goes along as `displayLocale`, for the answer to the person.
 */
export function deletionRequestPayload(input: {
  email: string;
  product: DeletionProduct;
  locale: string;
}): Record<string, unknown> {
  return {
    email: input.email.trim(),
    requestType: "delete",
    product: input.product,
    locale: processLocaleFor(input.locale),
    ...(isLocale(input.locale) ? { displayLocale: input.locale } : {}),
  };
}

/**
 * The 503 bodies the route sends before or instead of storing a request. Each
 * carries the public contact address, so each is a definite refusal. Any other
 * 5xx cannot establish that nothing was written and stays "uncertain".
 */
const DEFINITE_503 = new Set(["not_accepting_submissions", "temporarily_unavailable"]);

/**
 * POSTs one deletion request. The route answers one fixed 202 for every stored,
 * duplicate or deferred request (it never reveals whether an address is known),
 * so "accepted" means "recorded or already pending", never "deleted".
 */
export async function submitDeletionRequest(
  payload: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<DeletionRequestResult> {
  if (signal?.aborted) return { kind: "uncertain" };

  const controller = new AbortController();
  let interrupt!: () => void;
  const interrupted = new Promise<DeletionRequestResult>((resolve) => {
    interrupt = () => {
      resolve({ kind: "uncertain" });
      controller.abort();
    };
  });
  const deadline = setTimeout(interrupt, DELETION_REQUEST_TIMEOUT_MS);
  signal?.addEventListener("abort", interrupt, { once: true });

  const request = (async (): Promise<DeletionRequestResult> => {
    try {
      const response = await fetch("/api/data-request", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      const json: unknown = await response.json();
      const body = json && typeof json === "object" && !Array.isArray(json)
        ? json as Record<string, unknown>
        : null;
      if (response.status === 202) return { kind: "accepted" };
      // Another 2xx status is not the route's acceptance contract.
      if (response.ok) return { kind: "uncertain" };
      const error = typeof body?.error === "string" ? body.error : undefined;
      if (response.status >= 500 && !(response.status === 503 && error !== undefined && DEFINITE_503.has(error))) {
        return { kind: "uncertain" };
      }
      return { kind: "rejected", status: response.status, error, contact: readContact(body) };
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
