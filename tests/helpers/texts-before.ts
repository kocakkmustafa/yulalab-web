import "./host-before";
import { vi } from "vitest";

/**
 * YL-110: import this FIRST in a test of the legal pages as they are with `PRIVACY_NOTICE_LIVE` off (the way back is `false`,
 * so these words have to stay right). With the switch off no other fact of the next texts is shown; legal-text.test.tsx holds
 * that. The pages with the switch on: legal-text.test.tsx, privacy-notice.test.tsx and release-day.test.tsx.
 */
vi.mock("@/data/privacy-notice-switch", () => ({ PRIVACY_NOTICE_LIVE: false, NEXT_NOTICE_VERSION: null }));
