import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { MEASUREMENT_TEXTS } from "../src/data/measurement-choice-texts";
import { SUPPORTED_LOCALES, localePath } from "../src/i18n/locales";
import { watchPolicy } from "./helpers/content-security";
import { settled } from "./helpers/settled";

/**
 * YL-079, YL-103: the choice in a real browser, on a build with both switches on (project `measurement-on`, CI job
 * `measurement-e2e`). The choice itself goes to the real server; what is counted or measured is caught here.
 */
const en = MEASUREMENT_TEXTS.en;
const panel = (page: Page) => page.locator("[data-measurement-panel]");
const footerLink = (page: Page) => page.locator("footer [data-measurement-choice]");
const choices = async (page: Page) => (await page.context().cookies()).filter((c) => c.name.startsWith("yula_count_"));
const kept = (page: Page) => page.evaluate(() => Object.keys(sessionStorage).filter((key) => /^yula\.(session|utm)$/.test(key)).sort());

let sent: string[];
test.beforeEach(async ({ page }) => {
  sent = [];
  await page.addInitScript(() => {
    // The count leaves out a browser that says it is driven by a program.
    Object.defineProperty(navigator, "webdriver", { get: () => false });
    // As an ordinary request, so that the route below surely sees it.
    navigator.sendBeacon = (url, body) => {
      void fetch(url, { method: "POST", body, keepalive: true }).catch(() => {});
      return true;
    };
  });
  for (const path of ["/api/events", "/api/field-speed"]) {
    await page.route((url) => url.pathname === path, (route) => {
      sent.push(path);
      return route.fulfill({ status: 202, json: { accepted: true } });
    });
  }
});

/** The speed message is sent when the page is hidden. */
const hide = (page: Page) => page.evaluate(() => {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
  document.dispatchEvent(new Event("visibilitychange"));
});

/** The speed message has something to say only once the largest paint is measured, and that can come late. */
const painted = (page: Page) => page.evaluate(() => new Promise<void>((resolve) => {
  new PerformanceObserver(() => resolve()).observe({ type: "largest-contentful-paint", buffered: true });
}));

test("before the answer: nothing stored, nothing sent, and the page can be used", async ({ page }) => {
  const stopped = await watchPolicy(page);
  await page.goto("/?utm_source=links");
  await expect(panel(page)).toBeVisible();
  await expect(page.getByRole("region", { name: en.titleBoth })).toBeVisible();
  await expect(panel(page).locator("input, [aria-pressed=true]")).toHaveCount(0);
  await page.locator('footer a[href="/privacy"]').first().click();
  await expect(page).toHaveURL(/:\d+\/privacy$/);
  await hide(page);
  await page.waitForTimeout(500);
  expect(sent).toEqual([]);
  expect(await choices(page)).toEqual([]);
  expect(await kept(page)).toEqual([]);
  expect(await stopped()).toEqual([]);
});

test("the line in the visitor's language waits for the answer, then comes; nobody reaches it unseen", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, locale: "de-DE" });
  const page = await context.newPage();
  const line = page.locator("#read-here");
  await page.goto("/");
  await expect(panel(page)).toBeVisible();
  await expect(line).toBeHidden();
  await panel(page).getByRole("button", { name: en.noBoth, exact: true }).click();
  await expect(panel(page)).toHaveCount(0);
  await expect(line).toBeVisible();
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).scrollPaddingBottom)).toBe("64px");
  await context.close();
});

test("this build can measure at all, or the checks for silence below would say nothing", async ({ request }) => {
  expect(await (await request.get("/")).text()).toContain("/api/field-speed");
});

test("the speed script is in the HTML only, in none of the script files", async ({ request }) => {
  const html = await (await request.get("/")).text();
  const files = [...new Set([...html.matchAll(/\/_next\/static\/[^"'\\]+\.js/g)].map((match) => match[0]))];
  expect(files.length).toBeGreaterThan(0);
  for (const file of files) expect(await (await request.get(file)).text(), file).not.toContain("api/field-speed");
});

test("yes: 12 months, the open page is counted, the speed from the next page on", async ({ page }) => {
  await page.goto("/?utm_source=links");
  await panel(page).getByRole("button", { name: en.yesBoth }).click();
  await expect(panel(page)).toHaveCount(0);
  await expect.poll(() => sent).toEqual(["/api/events"]);
  expect(await kept(page)).toEqual(["yula.session", "yula.utm"]);
  const stored = await choices(page);
  expect(stored.map((c) => `${c.name}=${c.value}`).sort()).toEqual(["yula_count_speed=yes", "yula_count_visits=yes"]);
  for (const cookie of stored) expect(Math.abs(cookie.expires - Date.now() / 1000 - 365 * 86_400)).toBeLessThan(120);
  await hide(page);
  await page.waitForTimeout(300);
  expect(sent).not.toContain("/api/field-speed");

  await page.goto("/projects");
  await expect(page.locator("#main-content h1").first()).toBeVisible();
  await expect(panel(page)).toHaveCount(0);
  await painted(page);
  await hide(page);
  await expect.poll(() => sent).toContain("/api/field-speed");
});

test("no: as easy as yes, nothing sent or kept, and no page asks again", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto("/");
  const [no, yes] = [en.noBoth, en.yesBoth].map((name) => panel(page).getByRole("button", { name }));
  const [a, b] = [(await no.boundingBox())!, (await yes.boundingBox())!];
  expect([Math.round(a.width), Math.round(a.height), Math.round(a.y)]).toEqual([Math.round(b.width), Math.round(b.height), Math.round(b.y)]);
  expect((await panel(page).boundingBox())!.height).toBeLessThanOrEqual(800 * 0.6 + 1);
  await no.click();
  await expect(panel(page)).toHaveCount(0);
  for (const path of ["/", "/projects/lifeos", "/de"]) {
    await page.goto(path);
    await page.waitForTimeout(400);
    await expect(panel(page)).toHaveCount(0);
    await hide(page);
  }
  expect(sent).toEqual([]);
  expect(await kept(page)).toEqual([]);
});

test("taking it back from the footer, with the keyboard only", async ({ page }) => {
  await page.goto("/");
  await panel(page).getByRole("button", { name: en.yesBoth }).click();
  await expect.poll(() => sent).toEqual(["/api/events"]);
  expect(await kept(page)).toContain("yula.session");
  const before = sent.length;
  await footerLink(page).focus();
  await page.keyboard.press("Enter");
  await expect(panel(page).getByRole("heading", { name: en.settings })).toBeFocused();
  await expect(panel(page).getByRole("button", { name: `${en.visits}: ${en.yes}` })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Tab");
  await expect(panel(page).getByRole("button", { name: en.noBoth })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("status").filter({ hasText: en.saved })).toHaveCount(1);
  expect(await kept(page)).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
  await expect(footerLink(page)).toBeFocused();
  await page.waitForTimeout(1_200); // longer than a page takes to fade out when a link leads away
  expect(await page.locator("#main-content > div").first().evaluate((el) => getComputedStyle(el).opacity)).toBe("1");
  await page.goto("/");
  await page.waitForTimeout(400);
  await hide(page);
  await page.waitForTimeout(300);
  expect(sent).toHaveLength(before);
});

test("a browser that asks not to be tracked is not asked", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "globalPrivacyControl", { get: () => true }));
  await page.goto("/");
  await page.waitForTimeout(400);
  await expect(panel(page)).toHaveCount(0);
  await footerLink(page).click();
  await expect(panel(page)).toContainText(en.signal);
  expect(sent).toEqual([]);
});

for (const locale of SUPPORTED_LOCALES) {
  test(`${locale}: question, footer link and page in the language, without an accessibility fault`, async ({ page }) => {
    const t = MEASUREMENT_TEXTS[locale];
    await page.goto(localePath(locale));
    await expect(panel(page).getByRole("heading", { name: t.titleBoth })).toBeVisible();
    await panel(page).locator("summary").click();
    await expect(panel(page).getByRole("button", { name: `${t.speed}: ${t.no}` })).toBeVisible();
    if (locale === "ar") {
      const [no, yes] = [t.noBoth, t.yesBoth].map((name) => panel(page).getByRole("button", { name }));
      expect((await no.boundingBox())!.x).toBeGreaterThan((await yes.boundingBox())!.x); // right to left
    }
    const scan = await new AxeBuilder({ page }).include("[data-measurement-panel]")
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
    expect(scan.violations.map((fault) => fault.id)).toEqual([]);
    await expect(footerLink(page)).toHaveText(t.settings);
    const address = (await footerLink(page).getAttribute("href"))!;
    await page.goto(address);
    await expect(page.locator("html")).toHaveAttribute("dir", locale === "ar" ? "rtl" : "ltr");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(t.settings);
  });
}

test("light, on a narrow phone and at 400 % zoom: no accessibility fault, and the focus is never behind the question", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("yula.appearance.v1", "light"));
  for (const size of [{ width: 320, height: 640 }, { width: 320, height: 256 }]) {
    await page.setViewportSize(size);
    await page.goto("/contact");
    await expect(panel(page)).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await panel(page).locator("summary").click();
    const scan = await new AxeBuilder({ page }).include("[data-measurement-panel]")
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
    expect(scan.violations.map((fault) => fault.id)).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    const link = page.locator('footer a[href="/privacy"]').first();
    await link.focus();
    // What lies on top at the middle of the focused link is the link.
    await expect.poll(() => link.evaluate((el) => {
      const box = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    })).toBe(true);
  }
});

test("a link that already has the focus when the question opens is brought above it", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto("/contact");
  await panel(page).getByRole("button", { name: en.noBoth }).click();
  await expect(panel(page)).toHaveCount(0);
  const link = page.locator('footer a[href="/privacy"]').first();
  // At the lower edge of the window, where the question will lie.
  await link.evaluate((el: HTMLElement) => { el.scrollIntoView({ block: "end", behavior: "instant" }); el.focus({ preventScroll: true }); });
  const onTop = () => link.evaluate((el) => {
    const box = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  });
  expect(await onTop()).toBe(true);
  // The answer is gone, and the visitor comes back to the tab: the question opens again.
  await page.context().clearCookies();
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(panel(page)).toBeVisible();
  await settled(page);
  expect(await onTop()).toBe(true);
  await expect(link).toBeFocused();
});

test.describe("without JavaScript", () => {
  test.use({ javaScriptEnabled: false });
  test("the footer link leads to the same choice", async ({ page }) => {
    await page.goto("/");
    await footerLink(page).click();
    await page.getByRole("button", { name: `${en.speed}: ${en.no}` }).click();
    await expect(page.getByText(en.nowNo)).toHaveCount(1);
    await expect(page.getByText(en.nowNone)).toHaveCount(1);
    expect((await choices(page)).map((c) => `${c.name}=${c.value}`)).toEqual(["yula_count_speed=no"]);
  });
});
