import { expect, test } from "@playwright/test";

// YL-018e: no internal link of the home page carries a language twice, and every one of them answers with a page.
// Registered by two spec files so one definition runs against both builds (`production` = flag off,
// `w8-regression` = flag on). `mode` only names the tests. Twin pair: home-link-locale.spec.ts, experience-home-link-locale.spec.ts.
// Found by this test (flag on): StellaContent gave the already localized LifeOS address to the i18n `Link`, which
// added the language again (`/en/en/projects/lifeos`).

const LOCALES = [
  { locale: "tr", path: "/" },
  { locale: "en", path: "/en" },
  { locale: "de", path: "/de" },
  { locale: "ar", path: "/ar" },
] as const;

const LANGS = ["tr", "en", "de", "ar"];
const DOUBLED = new RegExp(`^/(${LANGS.join("|")})/(${LANGS.join("|")})(?:[/?#]|$)`);

export function carriesLanguageTwice(pathname: string): boolean {
  return DOUBLED.test(pathname);
}

export function defineHomeLinkLocaleSuite(mode: "3D off" | "3D on") {
  test.describe(`home page links carry the language once, ${mode}`, () => {
    for (const { locale, path } of LOCALES) {
      test(`${locale}: no internal link carries a language twice and every one answers with a page`, async ({ page, request }) => {
        await page.goto(path, { waitUntil: "load" });
        const hrefs = await page.$$eval("a[href]", (anchors) => anchors.map((a) => a.getAttribute("href") ?? ""));
        const internal = [
          ...new Set(
            hrefs
              .filter((href) => href.startsWith("/") && !href.startsWith("//"))
              .map((href) => new URL(href, "http://x").pathname),
          ),
        ];
        // Not vacuous: the home page has real internal links, among them the LifeOS card.
        expect(internal.length, "internal links found on the page").toBeGreaterThan(3);
        expect(internal.some((p) => p.endsWith("/projects/lifeos")), "the LifeOS link is on the page").toBe(true);

        expect(internal.filter(carriesLanguageTwice), "addresses that carry a language twice").toEqual([]);

        const broken: string[] = [];
        for (const address of internal) {
          const response = await request.get(address); // redirects are followed; the final page counts
          if (response.status() >= 400) broken.push(`${address} -> ${response.status()}`);
        }
        expect(broken, "addresses that do not answer with a page").toEqual([]);
      });
    }
  });
}
