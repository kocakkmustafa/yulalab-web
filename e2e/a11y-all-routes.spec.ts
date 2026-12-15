import { test, expect, type APIRequestContext } from "@playwright/test";
import { SUPPORTED_LOCALES } from "../src/i18n/locales";
import { collectBlockingViolations } from "./helpers/axe-blocking";
import { AXE_MIN_SCANNED_PER_LOCALE } from "./helpers/axe-floor";

/**
 * WEB-066: every route in the sitemap x tr / en / ar (RTL) is scanned with axe
 * (WCAG 2.0/2.1/2.2 A and AA tags); serious or critical violations fail the test.
 * The route list is derived from the build's own /sitemap.xml, never hand-written.
 * The homepage is scanned in production mode (flag off, 2D showcase); the 3D scene
 * stays covered by e2e/accessibility.spec.ts.
 */
const LOCALES = ["tr", "en", "ar"] as const;
type Locale = (typeof LOCALES)[number];

function localeOf(pathname: string): Locale | undefined {
  const first = pathname.split("/")[1] ?? "";
  if (first === "en" || first === "ar") return first;
  // tr is the unprefixed canonical locale; any other supported prefix is out of scope.
  if ((SUPPORTED_LOCALES as readonly string[]).includes(first)) return undefined;
  return "tr";
}

async function sitemapPaths(request: APIRequestContext): Promise<Record<Locale, string[]>> {
  const response = await request.get("/sitemap.xml");
  expect(response.status()).toBe(200);
  const xml = await response.text();
  const found: Record<Locale, Set<string>> = { tr: new Set(), en: new Set(), ar: new Set() };
  for (const match of xml.matchAll(/<loc>([^<]+)<\/loc>/g)) {
    const pathname = new URL(match[1].trim()).pathname.replace(/(.)\/+$/, "$1") || "/";
    const locale = localeOf(pathname);
    if (locale) found[locale].add(pathname);
  }
  return { tr: [...found.tr].sort(), en: [...found.en].sort(), ar: [...found.ar].sort() };
}

const rows: string[] = [];

for (const locale of LOCALES) {
  test(`no serious or critical accessibility violations on any sitemap route (${locale})`, async ({
    page,
    request,
  }, testInfo) => {
    test.setTimeout(900_000);
    const paths = (await sitemapPaths(request))[locale];
    expect(paths.length, `sitemap lists ${locale} routes`).toBeGreaterThan(0);

    const redirected: string[] = [];
    const failures: string[] = [];
    let scanned = 0;

    for (const path of paths) {
      const probe = await request.get(path, { maxRedirects: 0 });
      if (probe.status() === 307 || probe.status() === 308) {
        redirected.push(`${path} -> ${probe.status()}`);
        continue;
      }
      expect(probe.status(), `${path} answers 200`).toBe(200);

      await page.goto(path);
      if (locale === "ar") {
        await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
      }
      const violations = await collectBlockingViolations(page);
      scanned += 1;
      rows.push(`${locale} ${path}: ${violations.length}`);
      for (const violation of violations) {
        failures.push(
          `${locale} ${path} | ${violation.impact}: ${violation.id} (${violation.nodes} node(s); ${violation.targets})`,
        );
      }
    }

    const report = [
      `locale ${locale}: ${scanned} scanned, ${redirected.length} skipped as redirects, ${failures.length} blocking violation(s)`,
      `redirects skipped: ${redirected.join("; ") || "none"}`,
      ...rows.filter((row) => row.startsWith(`${locale} `)),
      ...failures,
    ].join("\n");
    await testInfo.attach(`a11y-${locale}.txt`, { body: report, contentType: "text/plain" });
    console.log(report);

    // Explicit count claim, derived from the sitemap (never a hard-coded number):
    // every listed route was either scanned or named as a redirect, none silently dropped.
    expect(scanned + redirected.length, "every sitemap route scanned or skipped as redirect").toBe(
      paths.length,
    );
    expect(scanned, "at least one page scanned").toBeGreaterThan(0);
    // WEB-197 lower bound: the equality above holds even if the sitemap shrinks, this does not.
    expect(
      scanned,
      `at least ${AXE_MIN_SCANNED_PER_LOCALE[locale]} ${locale} pages really scanned (floor in e2e/helpers/axe-floor.ts)`,
    ).toBeGreaterThanOrEqual(AXE_MIN_SCANNED_PER_LOCALE[locale]);
    expect(failures.join("\n"), report).toBe("");
  });
}
