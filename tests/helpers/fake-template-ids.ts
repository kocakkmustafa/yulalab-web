import { setTemplateIdOverrides } from "@/server/mail-templates";

/**
 * Obviously fake SendGrid template ids for fixtures (WEB-235). Same shape the
 * code pins ("d-" plus 32 characters), but no real provider id lives in a test.
 * Production ids and config are unchanged; `setTemplateIdOverrides` swaps these
 * in for the process, per test file (vitest isolates module state per file).
 */
export const FAKE_TEMPLATE_IDS = {
  SENDGRID_TEMPLATE_LEAD_INTERNAL_ROUTE_TR: "d-test0000000000000000000000000001",
  SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_TR: "d-test0000000000000000000000000002",
  SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_EN: "d-test0000000000000000000000000003",
} as const;

export function installFakeTemplateIds(): void {
  setTemplateIdOverrides(FAKE_TEMPLATE_IDS);
}
