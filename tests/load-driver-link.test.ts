import { afterEach, expect, it, vi } from "vitest";
import { linkFor } from "../scripts/ops/load/driver";
import { LINK_SECRET } from "../scripts/ops/load/stand";
import { openDataRequestLink } from "@/server/data-request-token";

/* YL-092: the load tool also measures a checkout from before the seal of the links. */
const token = "ab".repeat(32);
afterEach(() => vi.unstubAllEnvs());

it("a checkout with the seal: the link opens with the key of the site under test, so the site asks the database", () => {
  vi.stubEnv("DATA_REQUEST_TOKEN_CURRENT_KEY_ID", "load-test");
  vi.stubEnv("DATA_REQUEST_TOKEN_CURRENT_SECRET", LINK_SECRET);
  expect(linkFor(token)).not.toBe(token);
  expect(openDataRequestLink(linkFor(token), new Date())).toBe(token);
});

it("a checkout without it: the plain token, as that site mails it", () => {
  expect(linkFor(token, {})).toBe(token);
});
