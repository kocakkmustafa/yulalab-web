import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import PrivacyPage from "@/app/[locale]/privacy/page";

vi.mock("next-intl/server", () => ({ setRequestLocale: vi.fn() }));
vi.mock("@/i18n/navigation", () => ({ Link: "a" }));

/**
 * WEB-011: Ostinato is live, but the Motion apps share the single
 * /privacy/motion page. The privacy index must not draw a card for a
 * /privacy/<slug> route that does not exist.
 */
describe("privacy index links", () => {
  it("links only to privacy routes that exist, and never to /privacy/ostinato", async () => {
    const element = await PrivacyPage({ params: Promise.resolve({ locale: "en" }) });
    const html = renderToStaticMarkup(<NextIntlClientProvider locale="en" messages={{}}>{element}</NextIntlClientProvider>);
    const hrefs = [...html.matchAll(/href="\/privacy\/([a-z0-9-]+)"/g)].map((m) => m[1]);
    expect(hrefs.length).toBeGreaterThan(0);
    expect(hrefs).not.toContain("ostinato");
    expect(hrefs).toContain("motion");
    for (const slug of hrefs) {
      expect(existsSync(join(process.cwd(), "src", "app", "[locale]", "privacy", slug, "page.tsx")), `/privacy/${slug}`).toBe(true);
    }
  });
});
