import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { LANGUAGE_CASES, STATIC_FILES, URL_MATRIX, type MatrixEntry } from "../tests/fixtures/url-matrix";

/**
 * WEB-181, layer 2 of the static contract: the SAME matrix as
 * tests/static-contract.test.ts, played against a running base.
 *   today:  the local `next start` of the CI e2e job (default baseURL)
 *   later:  BASE_URL=https://<preview> pnpm exec playwright test e2e/static-contract.spec.ts
 *           (note: the config's webServer still starts locally; it is not used when BASE_URL is set)
 * Redirects are never followed for the FIRST answer; an own-site redirect is
 * followed once to check its final code. Off-site targets are not fetched.
 */
if (process.env.BASE_URL) test.use({ baseURL: process.env.BASE_URL });
test.use({ extraHTTPHeaders: { "accept-language": "tr" } });

const pathOf = (location: string, base: string) => {
  const url = new URL(location, base);
  return /^https?:\/\//.test(location) ? url.href : url.pathname;
};
const codes = (e: MatrixEntry) => (Array.isArray(e.firstStatus) ? e.firstStatus : [e.firstStatus]);
const notFoundTitle = (locale: string) =>
  JSON.parse(fs.readFileSync(path.join(process.cwd(), "messages", `${locale}.json`), "utf8")).notFound.title as string;

for (const { from, acceptLanguage, to } of LANGUAGE_CASES) {
  test(`language of ${from} for a browser with ${acceptLanguage} -> ${to ?? "English"}`, async ({ request, baseURL }) => {
    const res = await request.get(from, { maxRedirects: 0, headers: { "accept-language": acceptLanguage } });
    expect(res.status()).toBe(to ? 307 : 200);
    const location = res.headers()["location"];
    // The language redirect answers with a full address of the server; only its path is compared.
    expect(location ? new URL(location, baseURL ?? "http://x").pathname : null).toBe(to);
  });
}

for (const entry of URL_MATRIX) {
  test(`${entry.id} -> ${codes(entry).join("|")} [worker: ${entry.worker}]`, async ({ request, page, baseURL }) => {
    const res = await request.get(entry.path, { maxRedirects: 0 });
    expect(codes(entry), entry.path).toContain(res.status());

    if (entry.location) {
      expect(pathOf(res.headers()["location"] ?? "", baseURL ?? "http://x"), entry.path).toBe(entry.location);
      if (entry.finalStatus) {
        const next = await request.get(entry.finalPath!, { maxRedirects: 0 });
        expect(next.status(), `${entry.path} -> ${entry.finalPath}`).toBe(entry.finalStatus);
      }
    } else {
      expect(res.headers()["location"], entry.path).toBeUndefined();
    }

    if (entry.kind === "page" && entry.locale) {
      const html = await res.text();
      expect(html).toContain(`<html lang="${entry.locale}"`);
    }
    if (entry.kind === "not-found" && entry.locale) {
      // The raw 404 HTML is the framework error shell (`<html id="__next_error__">`, no lang);
      // the localized page is the RENDERED document, as e2e/not-found-locales.spec.ts reads it.
      const response = await page.goto(entry.path, { waitUntil: "load" });
      expect(response?.status()).toBe(404);
      await expect(page.locator("html")).toHaveAttribute("lang", entry.locale);
      await expect(page.getByRole("heading", { level: 1, name: notFoundTitle(entry.locale) })).toBeVisible();
    }
    if (entry.kind === "static-file") {
      const file = STATIC_FILES.find((f) => f.path === entry.path)!;
      expect(res.headers()["content-type"]).toMatch(file.contentType);
      if (entry.path === "/portfolio-registry.json") {
        expect(res.headers()["access-control-allow-origin"]).toBe("https://links.yulalab.com");
      }
    }
  });
}
