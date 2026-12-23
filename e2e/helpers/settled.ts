import { expect, type Page } from "@playwright/test";

/** Waits until the page stands still: a focus or a #link starts a smooth scroll, and before its end nothing is in its place. */
export const settled = (page: Page) => page.evaluate(() => new Promise<void>((resolve) => {
  let last = scrollY;
  let still = 0;
  const look = () => {
    still = scrollY === last ? still + 1 : 0;
    last = scrollY;
    if (still >= 10) resolve();
    else requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}));

/**
 * Waits until nothing in the page is under way: the typefaces are there, the footer has taken its place for the reveal
 * (24 px lower, eased over 800 ms, and `scrollHeight` counts that), and every movement that has an end has reached it.
 */
export async function atRest(page: Page) {
  await expect(page.locator("[data-site-footer]")).toHaveAttribute("data-reveal-state", /^(pending|in)$/);
  // The mono typeface is asked for only once the first paint is reported (src/lib/mono-later.ts); before that `fonts.ready` says nothing about it.
  await expect(page.locator("html")).not.toHaveAttribute("data-mono-later");
  await page.evaluate(async () => {
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    await frame();
    await document.fonts.ready;
    const underWay = () => document.getAnimations().filter((a) => a.timeline === document.timeline && a.playState === "running" && Number.isFinite(a.effect?.getComputedTiming().endTime));
    await frame();
    await frame();
    for (let now = underWay(); now.length; now = underWay()) {
      await Promise.allSettled(now.map((a) => a.finished));
      await frame();
    }
  });
  await settled(page);
}
