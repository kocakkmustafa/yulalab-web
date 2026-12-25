import fs from "node:fs";
import path from "node:path";
import { test, expect } from "@playwright/test";
import { SUPPORTED_LOCALES, localePath } from "../src/i18n/locales";

/**
 * WEB-135: an unprefixed address that looks like a language tag (/faq, /cv,
 * /abc, /sv, /zz-ZZ) has no path under it, so it is an ordinary unknown
 * address: a real 404 with the localized (default locale, en) not-found page,
 * not the bare, bodyless 404 the language-prefix guard in src/middleware.ts
 * answers for an unsupported prefix WITH a path under it (/sv/privacy).
 *
 * Contract per lone short path: whatever language the browser or a saved choice
 * names, there is no redirect (status 404, no `location` header), the h1 is read
 * from messages/en.json, html lang "en", robots noindex+nofollow. Under a
 * language (/de/faq) the 404 is in that language (same as WEB-077 four-letter
 * paths); the German case below pins both. Regression guards: the fourteen
 * locale roots answer 200, /lab and /why-yula still render, an unsupported
 * prefix with a path under it stays a bare 404, and a four-letter unknown path
 * keeps the behaviour WEB-077 pinned.
 */
const LONE_SHORT_PATHS = ["/faq", "/cv", "/abc", "/sv", "/zz-ZZ"] as const;
const PREFIXED_UNSUPPORTED = ["/sv/__yula_missing_route__", "/xx/privacy", "/zz-ZZ/privacy"] as const;

type Copy = { notFound: { title: string }; common: { home: string } };
const copyFor = (locale: string): Copy =>
  JSON.parse(fs.readFileSync(path.join(process.cwd(), "messages", `${locale}.json`), "utf8")) as Copy;
const rootCopy = (): Copy => copyFor("en");

for (const route of LONE_SHORT_PATHS) {
  test.describe(`lone short path (${route})`, () => {
    test("answers 404 with no redirect", async ({ request }) => {
      const response = await request.get(route, { maxRedirects: 0 });
      expect(response.status()).toBe(404);
      expect(response.headers()["location"]).toBeUndefined();
    });

    test("renders the localized not-found page", async ({ page }) => {
      const copy = rootCopy();
      expect(copy.notFound.title.trim().length).toBeGreaterThan(0);
      const response = await page.goto(route, { waitUntil: "load" });
      expect(response?.status()).toBe(404);
      await expect(page.locator("html")).toHaveAttribute("lang", "en");
      await expect(page.getByRole("heading", { level: 1, name: copy.notFound.title })).toBeVisible();
      await expect(
        page.locator('meta[name="robots"][content*="noindex"][content*="nofollow"]'),
      ).toHaveAttribute("content", /(?=.*noindex)(?=.*nofollow)/i);
    });
  });
}

// A visitor whose language preference is German: the address alone decides, so /faq is the English 404 for everybody.
// Its former address /en/faq leads there (307), and /de/faq ends in the localized German 404.
test("a lone short path ignores Accept-Language and a saved choice; /en/faq leads to it, /de/faq is the German 404", async ({
  request,
  page,
  baseURL,
}) => {
  for (const headers of [{ "Accept-Language": "de" }, { "Accept-Language": "tr", cookie: "NEXT_LOCALE=de" }] as Record<string, string>[]) {
    const plain = await request.get("/faq", { maxRedirects: 0, headers });
    expect(plain.status()).toBe(404);
    expect(plain.headers()["location"]).toBeUndefined();
  }
  const first = await request.get("/en/faq", { maxRedirects: 0, headers: { "Accept-Language": "de" } });
  expect(first.status()).toBe(307);
  // The redirect target is pinned whole (root and path), not just its path: it must be the request's own
  // origin (baseURL) plus /faq, never another host. `next start` names it without the origin, which means the same.
  expect(first.headers()["location"]).toBeDefined();
  expect(new URL(first.headers()["location"], new URL("/en/faq", baseURL)).toString()).toBe(new URL("/faq", baseURL).toString());

  const copy = copyFor("de");
  expect(copy.notFound.title.trim().length).toBeGreaterThan(0);
  const response = await page.goto("/de/faq", { waitUntil: "load" });
  expect(response?.status()).toBe(404);
  await expect(page.locator("html")).toHaveAttribute("lang", "de");
  await expect(page.getByRole("heading", { level: 1, name: copy.notFound.title })).toBeVisible();
  await expect(
    page.locator('meta[name="robots"][content*="noindex"][content*="nofollow"]'),
  ).toHaveAttribute("content", /(?=.*noindex)(?=.*nofollow)/i);
});

// Next's own trailing-slash rule (308 to the slashless address, before middleware) applies to every
// path alike; a short path must behave exactly like a four-letter one, then end in the same 404.
for (const route of ["/faq", "/yula-404-keep"] as const) {
  test(`a trailing slash on ${route} follows the framework slash rule, then ends in 404`, async ({ request }) => {
    const first = await request.get(`${route}/`, { maxRedirects: 0 });
    expect(first.status()).toBe(308);
    expect(new URL(first.headers()["location"] ?? "", "http://127.0.0.1").pathname).toBe(route);
    const followed = await request.get(`${route}/`);
    expect(followed.status()).toBe(404);
    expect(new URL(followed.url()).pathname).toBe(route);
  });
}

test("a four-letter unknown path keeps the same behaviour as before (404, no redirect, localized page)", async ({ request }) => {
  const response = await request.get("/yula-404-keep", { maxRedirects: 0 });
  expect(response.status()).toBe(404);
  expect(response.headers()["location"]).toBeUndefined();
  expect(await response.text()).toContain(rootCopy().notFound.title);
});

for (const route of PREFIXED_UNSUPPORTED) {
  test(`unsupported prefix with a path under it stays a bare 404 (${route})`, async ({ request }) => {
    const response = await request.get(route, { maxRedirects: 0 });
    expect(response.status()).toBe(404);
    expect(response.headers()["location"]).toBeUndefined();
    expect(response.headers()["x-middleware-rewrite"]).toBeUndefined();
    expect(await response.text()).toBe("");
  });
}

for (const locale of SUPPORTED_LOCALES) {
  test(`the ${locale} root answers 200`, async ({ request }) => {
    const response = await request.get(localePath(locale), { maxRedirects: 0 });
    expect(response.status()).toBe(200);
  });
}

for (const route of ["/lab", "/why-yula"] as const) {
  test(`real route ${route} still answers 200`, async ({ request }) => {
    const response = await request.get(route, { maxRedirects: 0 });
    expect(response.status()).toBe(200);
  });
}
