import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { SUPPORTED_LOCALES, localePath } from "../src/i18n/locales";
import { VERIFICATION_COPY } from "../src/data/verification-copy";
import { themeCopy } from "../src/components/theme/theme-copy";

const e2ePort = Number(process.env.YULA_E2E_PORT ?? "4173");

const TOKEN = "a".repeat(104);

test("verification HTTP responses retain their own nonce and referrer policy", async ({ request }) => {
  const cases = [
    ...SUPPORTED_LOCALES.map((locale) => ({ path: localePath(locale, "/data-request/verify"), locale })),
    { path: "/en/data-request/verify", locale: "en" },
    { path: "/en/data-request/%76erify", locale: "en" },
    { path: "/en/%64ata-request/verify", locale: "en" },
    { path: "/%65n/data-request/verify", locale: "en" },
    { path: "/%74r/data-request/verify", locale: "tr" },
    { path: "/EN/data-request/verify", locale: "en" },
    { path: "/pt-br/data-request/verify", locale: "pt-BR" },
    { path: "/zh-CN/data-request/verify", locale: "zh-Hans" },
  ];
  for (const { path, locale } of cases) {
    const response = await request.get(path, { maxRedirects: 3 });
    expect(response.status(), path).toBe(200);
    const html = await response.text();
    const scriptNonces = [...html.matchAll(/<script nonce="([^"]+)"/g)].map((match) => match[1]);
    // The page without a language in its address also holds the saved choice and the line for another language.
    expect(scriptNonces, path).toHaveLength(locale === "en" ? 4 : 2);
    const nonce = scriptNonces[0];
    expect(new Set(scriptNonces), path).toEqual(new Set([nonce]));
    expect(nonce, path).toBeTruthy();
    expect(html).toContain(`<style nonce="${nonce}"`);
    const csp = response.headers()["content-security-policy"];
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain(`script-src 'nonce-${nonce}'`);
    expect(csp).toContain(`style-src 'nonce-${nonce}'`);
    expect(csp).not.toMatch(/unsafe-inline|unsafe-eval|vercel/);
    expect(response.headersArray().filter((h) => h.name.toLowerCase() === "content-security-policy")).toHaveLength(1);
    expect(response.headers()["referrer-policy"]).toBe("no-referrer");
    expect(response.headers()["cache-control"]).toContain("no-store");
    expect(response.headers()["cross-origin-resource-policy"]).toBe("same-origin");
    expect(html).toContain(`<html lang="${locale}" dir="${locale === "ar" ? "rtl" : "ltr"}">`);
    const second = await request.get(path, { maxRedirects: 3 });
    expect(second.headers()["content-security-policy"]).not.toBe(csp);
  }
});

test("ordinary not-found neighbors retain the general response policy", async ({ request }) => {
  for (const path of [
    "/data-request/verify-child", "/tr/data-request/verify.extra",
    "/fr.test/data-request/verify", "/fr%2etest/data-request/verify",
  ]) {
    const response = await request.get(path);
    expect(response.status()).toBe(404);
    expect(response.headers()["content-security-policy"]).toContain("default-src 'self'");
    expect(response.headers()["referrer-policy"]).toBe("strict-origin-when-cross-origin");
    expect(await response.text()).not.toContain('<script nonce=');
  }
});

test("unsupported Chinese paths do not fall back to a Simplified capability document", async ({ request }) => {
  for (const tag of ["zh", "zh-TW", "zh-Hant", "zh-HK", "zh-MO"]) {
    const response = await request.get(`/${tag}/data-request/verify`, { maxRedirects: 0 });
    expect(response.status(), tag).toBe(404);
    expect(await response.text(), tag).not.toContain('<html lang="zh-Hans"');
  }
});

for (const locale of ["tr", "en"] as const) {
  test(`${locale} verification keeps the fragment local until explicit action`, async ({ page }) => {
    const route = localePath(locale, "/data-request/verify");
    const copy = VERIFICATION_COPY[locale];
    const appearance = themeCopy(locale);
    const button = copy.button;
    await page.emulateMedia({ colorScheme: "dark" });
    let posts = 0;
    let postedBody: unknown;
    const requests: string[] = [];
    page.on("request", (request) => requests.push(request.url()));
    await page.route("**/api/data-request", async (requestRoute) => {
      posts += 1;
      postedBody = requestRoute.request().postDataJSON();
      await requestRoute.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ verified: true }),
      });
    });

    await page.goto(`${route}#token=${TOKEN}`);
    await expect(page).toHaveURL(new RegExp(`${route}$`));
    expect(posts).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0]).not.toContain(TOKEN);
    await expect(page.locator("#status")).toHaveCSS("display", "block");
    await expect(page.locator("#appearance-session")).toBeHidden();
    await expect(page.locator("body")).toHaveCSS("background-color", "rgb(9, 6, 14)");
    await page.keyboard.press("Tab");
    await expect(page.getByRole("combobox", { name: appearance.label })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: button })).toBeFocused();
    await expect(page.getByRole("button", { name: button })).toHaveCSS("outline-style", "solid");
    await page.keyboard.press("Enter");
    await expect(page.locator("#status")).toBeVisible();
    await expect(page.locator("#status")).toHaveText(copy.verified);
    expect(posts).toBe(1);
    expect(postedBody).toEqual({ token: TOKEN });
  });

  test(`${locale} verification explains the no-script state without an inert action`, async ({ browser }) => {
    const context = await browser.newContext({ javaScriptEnabled: false, locale: "tr-TR" });
    const page = await context.newPage();
    const route = localePath(locale, "/data-request/verify");
    try {
      await page.goto(`http://127.0.0.1:${e2ePort}${route}#token=${TOKEN}`);
      await expect(page.getByRole("button")).toHaveCount(0);
      // Playwright text matchers skip <noscript> content, so read the parsed DOM text.
      expect(await page.locator("noscript").evaluate((element) => element.textContent?.trim())).toBe(VERIFICATION_COPY[locale].noScript);
      await expect(page.getByRole("combobox")).toBeDisabled();
      await expect(page.getByRole("link", { name: VERIFICATION_COPY[locale].contact })).toHaveAttribute("href", localePath(locale, "/contact"));
      await expect(page.getByRole("link", { name: VERIFICATION_COPY[locale].email })).toHaveAttribute("href", "mailto:support@yulalab.com");
    } finally {
      await context.close();
    }
  });
}

// YL-067 a: the address in a mail names its language, Turkish too; the plain one is English for every browser.
test("the mailed Turkish link opens the Turkish page in a German browser and keeps its token", async ({ browser }) => {
  const german = async (address: string) => {
    const context = await browser.newContext({ locale: "de-DE" });
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${e2ePort}${address}#token=${TOKEN}`);
    const seen = { lang: await page.locator("html").getAttribute("lang"), path: new URL(page.url()).pathname, buttons: await page.getByRole("button").count() };
    await context.close();
    return seen;
  };
  expect(await german("/tr/data-request/verify")).toEqual({ lang: "tr", path: "/tr/data-request/verify", buttons: 1 });
  expect(await german("/de/data-request/verify")).toMatchObject({ lang: "de", path: "/de/data-request/verify", buttons: 1 });
  // Its own button and the one that closes the line in German.
  expect(await german("/data-request/verify")).toEqual({ lang: "en", path: "/data-request/verify", buttons: 2 });
});

test("malformed fragment is inert, keyboard-safe, and does not overflow at 320px", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  let posts = 0;
  await page.route("**/api/data-request", async (requestRoute) => {
    posts += 1;
    await requestRoute.abort();
  });
  await page.goto("/tr/data-request/verify#token=not-a-capability");
  await expect(page).toHaveURL(/\/data-request\/verify$/);
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.getByRole("button", { name: /doğrula/i })).toHaveCount(0);
  expect(posts).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const accessibility = await new AxeBuilder({ page }).analyze();
  expect(accessibility.violations).toEqual([]);
});

test("verifying by keyboard never leaves it on the page body", async ({ page }) => {
  const copy = VERIFICATION_COPY.en;
  const replies = [false, true];
  await page.route("**/api/data-request", (requestRoute) => requestRoute.fulfill({
    status: 200, contentType: "application/json", body: JSON.stringify({ verified: replies.shift() }),
  }));
  await page.goto(`/data-request/verify#token=${TOKEN}`);
  await page.getByRole("button", { name: copy.button }).press("Enter");
  const retry = page.getByRole("button", { name: copy.retry });
  await expect(retry).toBeFocused();
  await retry.press("Enter");
  await expect(page.locator("#status")).toHaveText(copy.verified);
  await expect(page.locator("#status")).toBeFocused();
});

for (const failure of ["unconfirmed", "http-rejected", "network"] as const) {
  test(`${failure} verification failure retains an explicit retry and accessible exits`, async ({ page }) => {
    const copy = VERIFICATION_COPY.en;
    let posts = 0;
    await page.route("**/api/data-request", async (requestRoute) => {
      posts += 1;
      if (failure === "network") await requestRoute.abort();
      else await requestRoute.fulfill({
        status: failure === "unconfirmed" ? 200 : 400,
        contentType: "application/json",
        body: JSON.stringify({ verified: false }),
      });
    });
    await page.goto(`/data-request/verify#token=${TOKEN}`);
    expect(posts).toBe(0);
    await page.getByRole("button", { name: copy.button }).click();
    await expect(page.locator("#status")).toHaveAttribute("role", "alert");
    await expect(page.locator("#status")).toHaveText(failure === "unconfirmed" ? copy.failed : copy.uncertain);
    await expect(page.getByRole("button", { name: copy.retry })).toBeVisible();
    await expect(page.getByRole("button", { name: copy.retry })).toBeEnabled();
    await expect(page.getByRole("link", { name: copy.email })).toHaveAttribute("href", "mailto:support@yulalab.com");
    expect(posts).toBe(1);
    await page.getByRole("link", { name: copy.contact }).click();
    await expect(page).toHaveURL(/:\d+\/contact$/);
  });
}
