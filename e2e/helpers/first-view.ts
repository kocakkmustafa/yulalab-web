import { expect, type Locator, type Page } from "@playwright/test";

// YL-041a (WEB-008 first view). Shared by `first-view.spec.ts` (flag-off build, project `production`) and
// `experience-first-view.spec.ts` (flag-on build, project `w8-regression`): the same promise, checked in both builds.
// The promise: the home page title and its primary link are in the server HTML, visible, inside the first phone
// screen and usable, without JavaScript and while the scripts are still loading.

export const PHONE = { width: 390, height: 844 };
// Phone context options: touch, mobile viewport behaviour and a phone user agent, so the phone branches run.
export const PHONE_CONTEXT = {
  viewport: PHONE,
  hasTouch: true,
  isMobile: true,
  userAgent:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
} as const;

/** `en` is the unprefixed default; `ar` is right-to-left; `de` is the long-text language of the set. */
export const FIRST_VIEW_LOCALES = [
  { locale: "tr", path: "/tr", lang: "tr", dir: "ltr" },
  { locale: "en", path: "/", lang: "en", dir: "ltr" },
  { locale: "ar", path: "/ar", lang: "ar", dir: "rtl" },
  { locale: "de", path: "/de", lang: "de", dir: "ltr" },
] as const;

/**
 * Primary link of the first view. Flag off: the first call to action of scene 1. Flag on: the primary call to action
 * of the linear document's hero (`home_primary_cta`, the link to the portfolio). Both are server-rendered anchors.
 * Once the 3D journey has mounted, the same link is in the journey's hero (the third selector).
 */
export const PRIMARY_LINK = '[data-scene1-cta="products"], #experience-hero a[href="#experience-portfolio"], [data-experience-stage="hero"] a[href="#experience-portfolio"]';

export function titleOf(page: Page): Locator {
  return page.locator("main h1").first();
}

export function primaryLinkOf(page: Page): Locator {
  return page.locator(PRIMARY_LINK).first();
}

/** The server HTML (no script run) carries the title text and the primary anchor, inside <main>. */
export async function expectServerHtml(html: string, lang: string, dir: string) {
  expect(html).toContain(`<html lang="${lang}" dir="${dir}"`);
  const main = html.slice(html.indexOf('<main id="main-content"'));
  expect(main.length, "main element in the server HTML").toBeGreaterThan(100);
  const h1 = /<h1\b[^>]*>([\s\S]*?)<\/h1>/.exec(main);
  expect(h1, "h1 in the server HTML main").not.toBeNull();
  expect(h1![1].replace(/<[^>]*>/g, "").trim().length, "h1 text in the server HTML").toBeGreaterThan(3);
  expect(h1![0], "h1 is not hidden in the server HTML").not.toMatch(/opacity\s*:\s*0|display\s*:\s*none|hidden/i);
  const link = /<a\b[^>]*(?:data-scene1-cta="products"|href="#experience-portfolio")[^>]*>/.exec(main);
  expect(link, "primary link in the server HTML main").not.toBeNull();
  expect(link![0]).toMatch(/href="[^"]+"/);
}

/** Visible (own and ancestors' opacity, display, visibility), inside the first phone screen, not clipped, not covered. */
export async function expectFirstScreenUsable(page: Page, what: Locator, label: string) {
  await expect(what, `${label} visible`).toBeVisible();
  const box = await what.boundingBox();
  expect(box, `${label} box`).not.toBeNull();
  expect(box!.y, `${label} starts below the top`).toBeGreaterThanOrEqual(0);
  expect(box!.y + box!.height, `${label} ends inside the first screen`).toBeLessThanOrEqual(PHONE.height);
  expect(box!.x, `${label} left edge`).toBeGreaterThanOrEqual(-1);
  expect(box!.x + box!.width, `${label} right edge`).toBeLessThanOrEqual(PHONE.width + 1);
  const state = await what.evaluate((el) => {
    let opacity = 1;
    for (let node: Element | null = el; node; node = node.parentElement) opacity *= parseFloat(getComputedStyle(node).opacity);
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    const top = document.elementFromPoint(
      Math.min(Math.max(rect.left + rect.width / 2, 0), innerWidth - 1),
      Math.min(Math.max(rect.top + Math.min(rect.height / 2, 12), 0), innerHeight - 1),
    );
    return {
      opacity,
      pointerEvents: style.pointerEvents,
      checkVisible: el.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
      covered: !(top && (top === el || el.contains(top))),
      scrollWidth: document.documentElement.scrollWidth,
    };
  });
  expect(state.opacity, `${label} opacity including its ancestors`).toBe(1);
  expect(state.checkVisible, `${label} checkVisibility`).toBe(true);
  expect(state.pointerEvents, `${label} pointer-events`).not.toBe("none");
  expect(state.covered, `${label} is the element under its own centre`).toBe(false);
  expect(state.scrollWidth, "no sideways scroll").toBeLessThanOrEqual(PHONE.width);
}

export async function expectTitle(page: Page, lang: string, dir: string) {
  await expect(page.locator("html")).toHaveAttribute("lang", lang);
  await expect(page.locator("html")).toHaveAttribute("dir", dir);
  await expect(page.locator("main h1")).toHaveCount(1);
  await expectFirstScreenUsable(page, titleOf(page), "title");
}

export async function expectPrimaryLink(page: Page) {
  const link = primaryLinkOf(page);
  await expect(link).toHaveAttribute("href", /.+/);
  await expectFirstScreenUsable(page, link, "primary link");
}
