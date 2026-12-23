import "./helpers/texts-before";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { CURRENT_NOTICE_VERSION } from "@/lib/consent";
import { PRIVACY_NOTICE_LIVE } from "@/data/privacy-notice-switch";
import PrivacyPage from "@/app/[locale]/privacy/page";

vi.mock("next-intl/server", () => ({ setRequestLocale: vi.fn() }));
vi.mock("@/i18n/navigation", () => ({ Link: "a" }));

/**
 * YL-073: a merge must not change the published privacy notice. The words of /privacy, per language and with the form
 * closed and open, are pinned by hash. The notice is legal text: change a hash only together with an approved change of
 * the text, in the same commit and with a new notice version. Markup and styling are not pinned.
 */
const FIXTURE = path.resolve(import.meta.dirname, "fixtures/privacy-page-text.json");
const words = async (locale: string) => {
  const element = await PrivacyPage({ params: Promise.resolve({ locale }) });
  const html = renderToStaticMarkup(<NextIntlClientProvider locale={locale} messages={{}}>{element}</NextIntlClientProvider>);
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
};
const sha = (value: string) => createHash("sha256").update(value).digest("hex");

afterEach(() => vi.unstubAllEnvs());

describe("the published privacy notice is unchanged", () => {
  it("the next notice is off and the version people accept is the published one", () => {
    expect(PRIVACY_NOTICE_LIVE).toBe(false);
    expect(CURRENT_NOTICE_VERSION).toBe("2026-10-20");
  });

  it("in all languages, form closed and open", async () => {
    const seen: Record<string, { closed: string; open: string }> = {};
    for (const locale of SUPPORTED_LOCALES) {
      vi.stubEnv("LEADS_ENABLED", "0");
      const closed = await words(locale);
      vi.stubEnv("LEADS_ENABLED", "1");
      const open = await words(locale);
      expect(closed.length, locale).toBeGreaterThan(1000);
      expect(open, locale).not.toBe(closed);
      seen[locale] = { closed: sha(closed), open: sha(open) };
    }
    // Only for a deliberate renewal: delete the fixture, then run once with this variable.
    if (process.env.WRITE_PRIVACY_FIXTURE === "1" && !existsSync(FIXTURE)) {
      writeFileSync(FIXTURE, `${JSON.stringify(seen, null, 2)}\n`);
    }
    expect(seen).toEqual(JSON.parse(readFileSync(FIXTURE, "utf8")));
  });
});
