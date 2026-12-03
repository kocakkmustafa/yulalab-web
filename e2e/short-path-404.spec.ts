import fs from "node:fs";
import path from "node:path";
import { test, expect } from "@playwright/test";
import { SUPPORTED_LOCALES, localePath } from "../src/i18n/locales";

/**
 * WEB-135: an unprefixed address that looks like a language tag (/faq, /cv,
 * /abc, /sv, /zz-ZZ) has no path under it, so it is an ordinary unknown
 * address: a real 404 with the localized (default locale, tr) not-found page,
 * not the bare, bodyless 404 the language-prefix guard in src/middleware.ts
 * answers for an unsupported prefix WITH a path under it (/sv/privacy).
 *
 * Contract per lone short path: status 404, no `location` header (a 307 from
 * the locale middleware would be wrong), the h1 read from messages/tr.json,
 * html lang "tr", robots noindex+nofollow. Regression guards: the fourteen
 * locale roots answer 200, /lab and /why-yula still render, an unsupported
 * prefix with a path under it stays a bare 404, and a four-letter unknown path
 * keeps the behaviour WEB-077 pinned.
 */
const LONE_SHORT_PATHS = ["/faq", "/cv", "/abc", "/sv", "/zz-ZZ"] as const;
const PREFIXED_UNSUPPORTED = ["/sv/__yula_missing_route__", "/xx/privacy", "/zz-ZZ/privacy"] as const;

type Copy = { notFound: { title: string }; common: { home: string } };
const trCopy = (): Copy =>
  JSON.parse(fs.readFileSync(path.join(process.cwd(), "messages", "tr.json"), "utf8")) as Copy;

for (const route of LONE_SHORT_PATHS) {
  test.describe(`lone short path (${route})`, () => {
    test("answers 404 with no redirect", async ({ request }) => {
      const response = await request.get(route, { maxRedirects: 0 });
      expect(response.status()).toBe(404);
      expect(response.headers()["location"]).toBeUndefined();
    });

    test("renders the localized not-found page", async ({ page }) => {
      const copy = trCopy();
      expect(copy.notFound.title.trim().length).toBeGreaterThan(0);
      const response = await page.goto(route, { waitUntil: "load" });
      expect(response?.status()).toBe(404);
      await expect(page.locator("html")).toHaveAttribute("lang", "tr");
      await expect(page.getByRole("heading", { level: 1, name: copy.notFound.title })).toBeVisible();
      await expect(
        page.locator('meta[name="robots"][content*="noindex"][content*="nofollow"]'),
      ).toHaveAttribute("content", /(?=.*noindex)(?=.*nofollow)/i);
    });
  });
}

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
  expect(await response.text()).toContain(trCopy().notFound.title);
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
