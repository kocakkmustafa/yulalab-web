import { expect, test, type Page, type Request } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { SUPPORTED_LOCALES, localePath } from "../src/i18n/locales";
import { MOTION_CONSENT_COPY } from "../src/data/motion-consent-copy";
import { E2E_MOTION_CONSENT_ENDPOINT } from "./motion-consent-endpoint";

// Localhost-only: the page is pointed at a fake Supabase project through
// playwright.config.ts and every call to it is fulfilled here. This proves the
// page contract, not the live Motion Core function. Chromium does not apply
// CORS to responses fulfilled by page.route, so the function's
// Access-Control-Allow-Origin requirement is only provable against the live
// function (YUL-10); the header below just mirrors the expected response.
const e2ePort = Number(process.env.YULA_E2E_PORT ?? "4173");
const ORIGIN = `http://127.0.0.1:${e2ePort}`;
const TOKEN = "Q2xhdWRlLW1vdGlvbi1jb25zZW50LWUyZS10b2tlbjAx".slice(0, 43);
const PENDING = { status: "pending", teenEmail: "t***@example.com", expiresAt: "2026-10-30T12:00:00.000Z" };

type Step = { status: number; body: unknown };

async function fakeFunction(page: Page, steps: Step[]) {
  const posts: { body: unknown; request: Request }[] = [];
  const methods: string[] = [];
  await page.route(E2E_MOTION_CONSENT_ENDPOINT, async (route) => {
    methods.push(route.request().method());
    const step = steps.shift();
    if (!step) return route.abort();
    posts.push({ body: route.request().postDataJSON(), request: route.request() });
    await route.fulfill({
      status: step.status,
      contentType: "application/json",
      headers: { "access-control-allow-origin": ORIGIN },
      body: JSON.stringify(step.body),
    });
  });
  return { posts, methods };
}

function watchRequests(page: Page) {
  const seen: Request[] = [];
  page.on("request", (request) => seen.push(request));
  return seen;
}

function expectTokenNeverSent(seen: Request[]) {
  for (const request of seen) {
    expect(request.url(), request.url()).not.toContain(TOKEN);
    expect(request.headers()["referer"] ?? "", request.url()).not.toContain(TOKEN);
  }
}

test("consent HTTP responses own their nonce, connect-src and referrer policy", async ({ request }) => {
  const cases = [
    ...SUPPORTED_LOCALES.map((locale) => ({ path: localePath(locale, "/motion/consent"), locale })),
    { path: "/en/motion/consent", locale: "en" },
    { path: "/en/motion/%63onsent", locale: "en" },
    { path: "/%65n/motion/consent", locale: "en" },
    { path: "/EN/motion/consent", locale: "en" },
    { path: "/pt-br/motion/consent", locale: "pt-BR" },
  ];
  for (const { path, locale } of cases) {
    const response = await request.get(path, { maxRedirects: 3 });
    expect(response.status(), path).toBe(200);
    const html = await response.text();
    const nonces = [...html.matchAll(/<script nonce="([^"]+)"/g)].map((match) => match[1]);
    // The page without a language in its address also holds the saved choice and the line for another language.
    expect(nonces, path).toHaveLength(locale === "en" ? 4 : 2);
    expect(new Set(nonces).size, path).toBe(1);
    const csp = response.headers()["content-security-policy"];
    expect(response.headersArray().filter((h) => h.name.toLowerCase() === "content-security-policy"), path).toHaveLength(1);
    expect(csp, path).toContain("default-src 'none'");
    expect(csp, path).toContain(`script-src 'nonce-${nonces[0]}'`);
    expect(csp, path).toContain(`connect-src ${E2E_MOTION_CONSENT_ENDPOINT}`);
    expect(csp, path).not.toMatch(/unsafe-inline|unsafe-eval|vercel/);
    expect(response.headers()["referrer-policy"], path).toBe("no-referrer");
    expect(response.headers()["cache-control"], path).toContain("no-store");
    expect(response.headers()["x-robots-tag"], path).toContain("noindex");
    expect(html, path).toContain(`<html lang="${locale}" dir="${locale === "ar" ? "rtl" : "ltr"}">`);
  }
});

test("view then approve keeps the token out of URLs and Referer", async ({ page }) => {
  const seen = watchRequests(page);
  const fake = await fakeFunction(page, [
    { status: 200, body: { ...PENDING, locale: "tr" } },
    { status: 200, body: { status: "approved" } },
  ]);
  await page.goto(`/tr/motion/consent#token=${TOKEN}`);
  await expect(page).toHaveURL(/\/tr\/motion\/consent$/);
  const copy = MOTION_CONSENT_COPY.tr;
  await expect(page.locator("#teen")).toHaveText("Onay bekleyen hesap: t***@example.com");
  expect(await new AxeBuilder({ page }).analyze().then((result) => result.violations.map((v) => v.id))).toEqual([]);
  await page.getByRole("button", { name: copy.approve }).click();
  await expect(page.locator("#status")).toHaveText(copy.approved);
  await expect(page.getByRole("button", { name: copy.approve })).toBeHidden();
  expect(fake.methods).toEqual(["POST", "POST"]);
  expect(fake.posts.map((post) => post.body)).toEqual([
    { action: "view", token: TOKEN },
    { action: "decide", token: TOKEN, decision: "approve" },
  ]);
  for (const post of fake.posts) expect(post.request.headers()["content-type"]).toMatch(/^text\/plain/);
  expectTokenNeverSent(seen);
});

test("decline needs an explicit second confirmation and reports deletion", async ({ page }) => {
  const fake = await fakeFunction(page, [
    { status: 200, body: { ...PENDING, locale: "en" } },
    { status: 200, body: { status: "denied" } },
  ]);
  const copy = MOTION_CONSENT_COPY.en;
  await page.goto(`/motion/consent#token=${TOKEN}`);
  await page.getByRole("button", { name: copy.deny, exact: true }).click();
  await expect(page.locator("#warning")).toHaveText(copy.denyWarning);
  await expect(page.getByRole("button", { name: copy.denyConfirm })).toBeFocused();
  expect(fake.posts).toHaveLength(1);
  await page.getByRole("button", { name: copy.denyConfirm }).click();
  await expect(page.locator("#status")).toHaveText(copy.denied);
  expect(fake.posts[1].body).toEqual({ action: "decide", token: TOKEN, decision: "deny" });
});

test("sending by keyboard never leaves it on the page body", async ({ page }) => {
  await fakeFunction(page, [
    { status: 503, body: { error: "x" } },
    { status: 503, body: { error: "x" } },
    { status: 200, body: { ...PENDING, locale: "en" } },
    { status: 503, body: { error: "x" } },
    { status: 200, body: { status: "approved" } },
  ]);
  const copy = MOTION_CONSENT_COPY.en;
  await page.goto(`/motion/consent#token=${TOKEN}`);
  const retry = page.getByRole("button", { name: copy.retry });
  await retry.press("Enter");
  await expect(page.getByRole("alert")).toHaveText(copy.serverError);
  await expect(retry).toBeFocused();
  await retry.press("Enter");
  const approve = page.getByRole("button", { name: copy.approve });
  await approve.press("Enter");
  await expect(page.getByRole("alert")).toHaveText(copy.serverError);
  await expect(approve).toBeFocused();
  await approve.press("Enter");
  await expect(page.locator("#status")).toHaveText(copy.approved);
  await expect(page.locator("#status")).toBeFocused();
});

for (const [name, step, target] of [
  ["a pending request", { status: 200, body: { ...PENDING, locale: "en" } }, "#heading"],
  ["an unknown link", { status: 404, body: { error: "x" } }, "#status"],
  ["an expired link", { status: 410, body: { status: "expired" } }, "#status"],
] as const) {
  test(`a retry by keyboard that ends in ${name} puts the keyboard on what appeared`, async ({ page }) => {
    await fakeFunction(page, [{ status: 503, body: { error: "x" } }, step]);
    await page.goto(`/motion/consent#token=${TOKEN}`);
    await page.getByRole("button", { name: MOTION_CONSENT_COPY.en.retry }).press("Enter");
    await expect(page.locator(target)).toBeFocused();
  });
}

test("the request language chosen in the app wins over the link language", async ({ page }) => {
  await fakeFunction(page, [{ status: 200, body: { ...PENDING, locale: "de" } }]);
  await page.goto(`/tr/motion/consent#token=${TOKEN}`);
  await expect(page.locator("h1")).toHaveText(MOTION_CONSENT_COPY.de.heading);
  await expect(page.locator("html")).toHaveAttribute("lang", "de");
});

for (const [status, key] of [[404, "invalid"], [410, "expired"], [503, "serverError"]] as const) {
  test(`a ${status} view shows the ${key} state`, async ({ page }) => {
    await fakeFunction(page, [{ status, body: status === 410 ? { status: "expired" } : { error: "x" } }]);
    await page.goto(`/motion/consent#token=${TOKEN}`);
    await expect(page.getByRole("alert")).toHaveText(MOTION_CONSENT_COPY.en[key]);
    await expect(page.getByRole("button", { name: MOTION_CONSENT_COPY.en.approve })).toBeHidden();
    await expect(page.getByRole("button", { name: MOTION_CONSENT_COPY.en.retry })).toBeVisible({ visible: status === 503 });
  });
}

test("a malformed fragment never contacts the function", async ({ page }) => {
  const fake = await fakeFunction(page, []);
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto("/motion/consent#token=not-a-capability");
  await expect(page.getByRole("alert")).toHaveText(MOTION_CONSENT_COPY.en.invalid);
  expect(fake.methods).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("no-script visitors get an explanation and no inert buttons", async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false, locale: "tr-TR" });
  const page = await context.newPage();
  try {
    await page.goto(`${ORIGIN}/motion/consent#token=${TOKEN}`);
    await expect(page.getByRole("button")).toHaveCount(0);
    expect(await page.locator("noscript").evaluate((element) => element.textContent?.trim())).toBe(MOTION_CONSENT_COPY.en.noScript);
    await expect(page.getByRole("link", { name: MOTION_CONSENT_COPY.en.email })).toHaveAttribute("href", "mailto:support@yulalab.com");
  } finally {
    await context.close();
  }
});

// WEB-154: named acceptance checks for the parental-consent page. Each pins the
// behaviour of src/app/[locale]/motion/consent/route.ts as it is today.
test("consent page response carries a nonce CSP and every inline script uses that nonce", async ({ request }) => {
  const response = await request.get("/motion/consent");
  expect(response.status()).toBe(200);
  const html = await response.text();
  const csp = response.headers()["content-security-policy"];
  const nonce = /script-src 'nonce-([^']+)'/.exec(csp)?.[1];
  expect(nonce).toBeTruthy();
  const scriptTags = [...html.matchAll(/<script\b[^>]*>/g)].map((match) => match[0]);
  expect(scriptTags.length).toBeGreaterThan(0);
  for (const tag of scriptTags) expect(tag).toBe(`<script nonce="${nonce}">`);
});

test("consent page sends Referrer-Policy no-referrer", async ({ request }) => {
  const response = await request.get("/motion/consent");
  expect(response.headers()["referrer-policy"]).toBe("no-referrer");
});

test("consent page sends Cache-Control no-store", async ({ request }) => {
  const response = await request.get("/motion/consent");
  expect(response.headers()["cache-control"]).toContain("no-store");
});

test("the #token fragment is removed from the address bar after load", async ({ page }) => {
  await fakeFunction(page, [{ status: 200, body: { ...PENDING, locale: "en" } }]);
  await page.goto(`/motion/consent#token=${TOKEN}`);
  await expect(page.locator("#teen")).toBeVisible();
  expect(page.url()).toBe(`${ORIGIN}/motion/consent`);
  expect(page.url()).not.toContain("token");
  expect(await page.evaluate(() => location.hash)).toBe("");
});

test("approve flow posts the decide/approve body and shows the approved screen", async ({ page }) => {
  const fake = await fakeFunction(page, [
    { status: 200, body: { ...PENDING, locale: "en" } },
    { status: 200, body: { status: "approved" } },
  ]);
  const copy = MOTION_CONSENT_COPY.en;
  await page.goto(`/motion/consent#token=${TOKEN}`);
  await page.getByRole("button", { name: copy.approve }).click();
  await expect(page.locator("#status")).toHaveText(copy.approved);
  expect(fake.posts[1].request.url()).toBe(E2E_MOTION_CONSENT_ENDPOINT);
  expect(fake.posts[1].body).toEqual({ action: "decide", token: TOKEN, decision: "approve" });
});

test("decline flow posts the decide/deny body and shows the denied screen", async ({ page }) => {
  const fake = await fakeFunction(page, [
    { status: 200, body: { ...PENDING, locale: "en" } },
    { status: 200, body: { status: "denied" } },
  ]);
  const copy = MOTION_CONSENT_COPY.en;
  await page.goto(`/motion/consent#token=${TOKEN}`);
  await page.getByRole("button", { name: copy.deny, exact: true }).click();
  await page.getByRole("button", { name: copy.denyConfirm }).click();
  await expect(page.locator("#status")).toHaveText(copy.denied);
  expect(fake.posts[1].request.url()).toBe(E2E_MOTION_CONSENT_ENDPOINT);
  expect(fake.posts[1].body).toEqual({ action: "decide", token: TOKEN, decision: "deny" });
});

// The page maps only HTTP 404 -> invalid and 410 -> expired (route.ts:158-159);
// it ignores the response body, so "used" and "revoked" links are shown with
// whatever screen the status code selects.
test("an expired link shows the expired error screen", async ({ page }) => {
  await fakeFunction(page, [{ status: 410, body: { status: "expired" } }]);
  await page.goto(`/motion/consent#token=${TOKEN}`);
  await expect(page.getByRole("alert")).toHaveText(MOTION_CONSENT_COPY.en.expired);
  await expect(page.getByRole("button", { name: MOTION_CONSENT_COPY.en.approve })).toBeHidden();
});

test("an already used link shows the expired-or-used error screen", async ({ page }) => {
  await fakeFunction(page, [{ status: 410, body: { status: "used" } }]);
  await page.goto(`/motion/consent#token=${TOKEN}`);
  await expect(page.getByRole("alert")).toHaveText(MOTION_CONSENT_COPY.en.expired);
  await expect(page.getByRole("button", { name: MOTION_CONSENT_COPY.en.approve })).toBeHidden();
});

test("a revoked link shows the invalid error screen", async ({ page }) => {
  await fakeFunction(page, [{ status: 404, body: { status: "revoked" } }]);
  await page.goto(`/motion/consent#token=${TOKEN}`);
  await expect(page.getByRole("alert")).toHaveText(MOTION_CONSENT_COPY.en.invalid);
  await expect(page.getByRole("button", { name: MOTION_CONSENT_COPY.en.approve })).toBeHidden();
});

// YL-067e: a link whose decision was already made. Only a function that sends
// these answers shows them; every other test in this file is unchanged.
const DAY = "2026-12-20T12:00:00.000Z";
const APPROVED = { status: "approved", teenEmail: "t***@example.com", decidedAt: DAY };

test("an approval is taken back by keyboard, only after the confirmation, and the token stays out of URLs, storage and the console", async ({ page }) => {
  const seen = watchRequests(page);
  const lines: string[] = [];
  page.on("console", (message) => lines.push(message.text()));
  page.on("pageerror", (error) => lines.push(String(error)));
  const fake = await fakeFunction(page, [
    { status: 200, body: { ...APPROVED, locale: "en" } },
    { status: 503, body: { error: "server_unavailable" } },
    { status: 200, body: { status: "withdrawn" } },
  ]);
  const copy = MOTION_CONSENT_COPY.en;
  await page.goto(`/motion/consent#token=${TOKEN}`);
  await expect(page.locator("#decided-day")).toHaveText("You approved on December 20, 2026.");
  await expect(page.locator("#decided-account")).toHaveText("Account you approved: t***@example.com");
  await expect(page.getByRole("button")).toHaveCount(1);
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: copy.withdraw })).toBeFocused();
  // A key that is held down repeats: it must not answer the question.
  await page.keyboard.down("Enter");
  await page.keyboard.down("Enter");
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await expect(page.locator("#withdraw-warning")).toBeFocused();
  await expect(page.locator("#withdraw-warning")).toHaveText(copy.withdrawWarning);
  expect(fake.posts).toHaveLength(1);
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: copy.withdrawConfirm })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alert")).toHaveText(copy.serverError);
  await expect(page.getByRole("button", { name: copy.withdrawConfirm })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("status")).toHaveText(copy.withdrawn);
  await expect(page.locator("#status")).toBeFocused();
  await expect(page.getByRole("button")).toHaveCount(0);
  expect(fake.posts.map((post) => post.body)).toEqual([
    { action: "view", token: TOKEN },
    { action: "withdraw", token: TOKEN },
    { action: "withdraw", token: TOKEN },
  ]);
  expectTokenNeverSent(seen);
  expect(page.url()).toBe(`${ORIGIN}/motion/consent`);
  expect(lines.join("\n")).not.toContain(TOKEN);
  expect(await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.cookie, history.state]))).not.toContain(TOKEN);
});

for (const locale of SUPPORTED_LOCALES) {
  test(`decided links fit a narrow screen and pass axe in ${locale}`, async ({ page }) => {
    const copy = MOTION_CONSENT_COPY[locale];
    const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    const problems = async () => (await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id);
    await page.setViewportSize({ width: 320, height: 720 });
    await fakeFunction(page, [
      { status: 200, body: { ...APPROVED, locale } },
      { status: 200, body: { status: "withdrawn", decidedAt: DAY, locale } },
    ]);
    await page.goto(`${localePath(locale, "/motion/consent")}#token=${TOKEN}`);
    await expect(page.locator("html")).toHaveAttribute("dir", locale === "ar" ? "rtl" : "ltr");
    await expect(page.locator("#decided-day")).toBeVisible();
    await page.getByRole("button", { name: copy.withdraw, exact: true }).click();
    await expect(page.getByRole("button", { name: copy.withdrawConfirm, exact: true })).toBeVisible();
    expect(await fits()).toBe(true);
    expect(await problems()).toEqual([]);
    // The same link again in the same tab changes only the fragment.
    await page.goto(`${localePath(locale, "/motion/consent")}#token=${TOKEN}`);
    await expect(page.getByRole("status")).toHaveText(copy.withdrawn);
    await expect(page.getByRole("button")).toHaveCount(0);
    expect(await page.evaluate(() => location.hash)).toBe("");
    expect(await fits()).toBe(true);
    expect(await problems()).toEqual([]);
  });
}

test("a refusal that keeps the account says so and sends the same word back", async ({ page }) => {
  const fake = await fakeFunction(page, [
    { status: 200, body: { ...PENDING, refusal: "kept", locale: "de" } },
    { status: 200, body: { status: "denied", refusal: "kept" } },
  ]);
  const copy = MOTION_CONSENT_COPY.de;
  await page.goto(`/de/motion/consent#token=${TOKEN}`);
  await expect(page.locator("#intro")).toHaveText(copy.introKept);
  await page.getByRole("button", { name: copy.deny, exact: true }).click();
  await expect(page.locator("#warning")).toHaveText(copy.denyWarningKept);
  await page.getByRole("button", { name: copy.denyConfirmKept, exact: true }).click();
  await expect(page.getByRole("status")).toHaveText(copy.deniedKept);
  expect(fake.posts[1].body).toEqual({ action: "decide", token: TOKEN, decision: "deny", refusal: "kept" });
});
