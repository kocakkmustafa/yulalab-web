import { vi } from "vitest";

/**
 * YL-110: import this FIRST in a test that speaks to the sender SendGrid (its settings, its addresses, its answers). It holds
 * the switch of `src/data/mail-provider-switch.ts` there, whatever the site sends with today, so the commit that turns the
 * switch changes no result. The same with Google: mail-google*.test.ts(x) and release-day.test.tsx.
 */
vi.mock("@/data/mail-provider-switch", () => ({ MAIL_PROVIDER: "sendgrid" }));
