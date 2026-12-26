import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { articleNotes } from "../src/data/notes";
import { SUPPORTED_LOCALES, localePath } from "../src/i18n/locales";
import { settled } from "./helpers/settled";

/** YL-105 (W5): the content pages in the new look, on a build with NEXT_PUBLIC_JOURNEY_PAGES=1 (project `journey-on`). */
const PAGES = [
  "/notes", `/notes/${articleNotes[0].slug}`, "/terms", "/privacy", "/privacy/lifeos", "/privacy/braavolabs", "/privacy/burunfarki", "/privacy/motion",
  "/delete-account/lifeos", "/delete-account/motion", "/accessibility",
];
/** What sticks out of the window, with the words it belongs to. */
const wide = (page: Page) => page.evaluate(() => {
  const out = [...document.querySelectorAll("[data-journey] :is(h1, h2, h3, p, li, a, code, span, time, summary, input, textarea, button)")].filter((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && getComputedStyle(el).position !== "absolute" && (r.left < -0.5 || r.right > innerWidth + 0.5);
  });
  return [...out.map((el) => `${el.tagName} ${el.textContent?.slice(0, 40)}`), ...(document.documentElement.scrollWidth > document.documentElement.clientWidth ? ["the page scrolls sideways"] : [])];
});

for (const locale of SUPPORTED_LOCALES) {
  test(`${locale}: no page runs over, at 320 px and at 200 % zoom`, async ({ page }) => {
    for (const path of PAGES) {
      await page.setViewportSize({ width: 320, height: 800 });
      expect((await page.goto(localePath(locale, path)))!.status(), path).toBe(200);
      await expect(page.locator("[data-journey=content] h1")).toBeVisible();
      expect(await wide(page), `${path} 320`).toEqual([]);
      await page.setViewportSize({ width: 640, height: 400 });
      expect(await wide(page), `${path} 640`).toEqual([]);
    }
  });
}

test("Arabic: the points of a list stand inside the text, and the lines of a long title do not touch", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/ar/privacy/lifeos");
  const lists = await page.locator("[data-journey=content] :is(ul.list-disc, ol.list-decimal)").evaluateAll((els) => els.map((el) => [getComputedStyle(el).paddingInlineStart, getComputedStyle(el).paddingInlineEnd].join(" ")));
  expect(lists.length).toBeGreaterThan(3);
  expect(new Set(lists)).toEqual(new Set(["20px 0px"]));
  const title = await page.locator("h1").evaluate((el) => { const { lineHeight, fontSize } = getComputedStyle(el); return parseFloat(lineHeight) / parseFloat(fontSize); });
  expect(title).toBeGreaterThanOrEqual(1.2);
  await page.goto("/hi/projects");
  const list = await page.locator("[data-journey=projects] h1").evaluate((el) => { const { lineHeight, fontSize } = getComputedStyle(el); return parseFloat(lineHeight) / parseFloat(fontSize); });
  expect(list).toBeGreaterThanOrEqual(1.2);
});

for (const width of [1280, 390]) {
  test(`${width}: a direct link shows its heading below the site header`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    for (const [path, id] of [["/terms", "governing-law"], ["/ar/privacy/motion", "motion-account-deletion"], ["/tr/notes", articleNotes[0].slug]]) {
      await page.goto(`${path}#${id}`);
      const heading = page.locator(`[id="${id}"]`).first();
      await settled(page);
      await expect(heading).toBeInViewport();
      const header = (await page.locator("[data-site-header]").boundingBox())!;
      expect((await heading.boundingBox())!.y, `${path}#${id}`).toBeGreaterThanOrEqual(header.y + header.height - 1);
    }
  });
}

test("the link beside a heading: by keyboard, with the heading as its name, into the address", async ({ page }) => {
  await page.goto("/terms");
  const link = page.getByRole("link", { name: "3. Subscriptions and payments", exact: true });
  await link.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/:\d+\/terms#subscriptions-and-payments$/);
  const box = (await link.boundingBox())!;
  expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(24);
});

test("text can be selected, and what is copied is the text alone", async ({ page }) => {
  await page.goto("/terms");
  const copied = await page.locator("#acceptance").evaluate((heading) => {
    const range = document.createRange();
    range.selectNodeContents(heading.closest("section")!);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
    return getSelection()!.toString();
  });
  expect(copied).toMatch(/^1\. Acceptance\s+Anyone who uses the Services/);
  expect(copied).not.toContain("#");
});

test("on paper: dark words, no link signs, nothing runs over", async ({ page }) => {
  await page.emulateMedia({ media: "print" });
  await page.setViewportSize({ width: 720, height: 1000 });
  for (const path of ["/terms", "/ar/privacy/motion", "/tr/notes"]) {
    await page.goto(path);
    await expect(page.locator("[data-linked-heading] > a").first()).toBeHidden();
    const light = await page.locator("[data-journey] :is(h1, h2, p)").evaluateAll((els) => els.filter((el) => el.getClientRects().length > 0)
      .map((el) => getComputedStyle(el).color.match(/[\d.]+/g)!.slice(0, 3).map(Number)).filter((rgb) => Math.max(...rgb) > 110));
    expect(light, path).toEqual([]);
    expect(await wide(page), path).toEqual([]);
  }
});

test.describe("without JavaScript", () => {
  test.use({ javaScriptEnabled: false });
  test("the text is whole and a heading's link works", async ({ page }) => {
    await page.goto("/terms");
    expect(await page.locator("[data-linked-heading]").count()).toBe(14); // The 14 published parts; "what changed" comes back with the next terms, then 15.
    await page.getByRole("link", { name: "14. Contact", exact: true }).click();
    await expect(page.locator("#contact")).toBeInViewport();
  });
});

for (const theme of ["dark", "light"] as const) for (const path of ["/terms", "/ar/privacy/motion", "/privacy", "/tr/notes"]) {
  test(`${path} ${theme}: no accessibility fault`, async ({ page }) => {
    await page.addInitScript((value) => localStorage.setItem("yula.appearance.v1", value), theme);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(path);
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    const { violations } = await new AxeBuilder({ page }).include("[data-journey]").analyze();
    expect(violations.map(({ id, nodes }) => [id, nodes.map((n) => n.target)])).toEqual([]);
  });
}
