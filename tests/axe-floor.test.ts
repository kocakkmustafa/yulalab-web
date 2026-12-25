import { describe, expect, it } from "vitest";
import sitemap from "@/app/sitemap";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { AXE_MIN_SCANNED_PER_LOCALE } from "../e2e/helpers/axe-floor";

// WEB-197: the axe floor (e2e/helpers/axe-floor.ts) must stay reachable from the sitemap.
// If the sitemap shrinks below the floor, the e2e scan could never reach it; this fails early.
function countFor(locale: "tr" | "en" | "ar"): number {
  return sitemap().filter((entry) => {
    const first = new URL(entry.url).pathname.split("/")[1] ?? "";
    const prefixed = (SUPPORTED_LOCALES as readonly string[]).includes(first);
    return locale === "en" ? !prefixed : first === locale;
  }).length;
}

describe("axe scan lower bound", () => {
  it.each(["tr", "en", "ar"] as const)("sitemap lists at least the floor of %s pages", (locale) => {
    expect(countFor(locale)).toBeGreaterThanOrEqual(AXE_MIN_SCANNED_PER_LOCALE[locale]);
  });
  it("floor is at least 30 per locale and covers tr, en and ar", () => {
    expect(Object.keys(AXE_MIN_SCANNED_PER_LOCALE)).toEqual(["tr", "en", "ar"]);
    for (const value of Object.values(AXE_MIN_SCANNED_PER_LOCALE)) expect(value).toBeGreaterThanOrEqual(30);
  });
});
