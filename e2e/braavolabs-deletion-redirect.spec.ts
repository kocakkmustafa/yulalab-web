import { test, expect } from "@playwright/test";

/**
 * WEB-010: Braavolabs account deletion has no yulalab.com page. The old path
 * /delete-account/braavolabs answers a PERMANENT redirect (308) to the address
 * the store listings use, in every locale (English unprefixed, and under its former /en). The test never
 * follows the redirect: it reads the status and the Location header only, so no
 * request leaves the local server.
 */
const TARGET = "https://www.braavolabs.com/legal/account-deletion";

const LOCALES = [
  ["tr", "/tr"],
  ["en", ""],
  ["es-419", "/es-419"],
  ["pt-BR", "/pt-BR"],
  ["de", "/de"],
  ["fr", "/fr"],
  ["ja", "/ja"],
  ["ar", "/ar"],
  ["it", "/it"],
  ["ko", "/ko"],
  ["id", "/id"],
  ["pl", "/pl"],
  ["hi", "/hi"],
  ["zh-Hans", "/zh-Hans"],
  ["en, former address", "/en"],
] as const;

for (const [locale, prefix] of LOCALES) {
  test(`${prefix}/delete-account/braavolabs answers 308 to the Braavolabs page (${locale})`, async ({ request }) => {
    const response = await request.get(`${prefix}/delete-account/braavolabs`, { maxRedirects: 0 });
    expect(response.status()).toBe(308);
    expect(response.headers()["location"]).toBe(TARGET);
  });
}

test("the sitemap lists no Braavolabs deletion URL", async ({ request }) => {
  const response = await request.get("/sitemap.xml");
  expect(response.status()).toBe(200);
  expect(await response.text()).not.toContain("delete-account/braavolabs");
});
