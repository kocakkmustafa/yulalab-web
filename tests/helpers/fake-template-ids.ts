import { setTemplateIdOverrides } from "@/server/mail-templates";

/**
 * Fake SendGrid template ids for fixtures (WEB-235) in the real dynamic template
 * shape ("d-" plus 32 lowercase hex characters, WEB-256), recognisable by their
 * repeated pattern; no real provider id lives in a test.
 * Production ids and config are unchanged; `setTemplateIdOverrides` swaps these
 * in for the process, per test file (vitest isolates module state per file).
 */
export const FAKE_TEMPLATE_IDS = {
  SENDGRID_TEMPLATE_LEAD_INTERNAL_ROUTE_TR: "d-fa4efa4efa4efa4efa4efa4efa4e0001",
  SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_TR: "d-fa4efa4efa4efa4efa4efa4efa4e0002",
  SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_EN: "d-fa4efa4efa4efa4efa4efa4efa4e0003",
} as const;

export function installFakeTemplateIds(): void {
  setTemplateIdOverrides(FAKE_TEMPLATE_IDS);
}
