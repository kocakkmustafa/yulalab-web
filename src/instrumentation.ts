import type { Instrumentation } from "next";
import { reportControlErrorAtStart, reportError, withholdErrorDetails } from "@/server/error-report";

/**
 * YL-078: Next.js calls `register` once per server process, before the first request, and
 * `onRequestError` for every error that no route or page caught.
 */
export function register(): void {
  // Development keeps whole errors: they stay on the developer's own machine.
  if (process.env.NODE_ENV === "production") withholdErrorDetails();
  reportControlErrorAtStart();
}

/** The request (address, headers) is passed by Next.js and not read here. */
export const onRequestError: Instrumentation.onRequestError = (error, _request, context) => {
  reportError(error, context.routePath);
};
