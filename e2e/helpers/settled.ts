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
 * Waits until nothing in the page is under way: the typefaces are there, the footer waits for its entrance, and every
 * movement that has an end has reached it. Then the footer's entrance is taken away: it stands 24 px lower until it is
 * seen, and Chromium counts in `scrollHeight` only as much of that as it had moved at the last layout, whatever caused
 * it. Measured 2026-12-23: 3496 to 3500 on the same page with every box in the same place. Without it, one height.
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
    const footer = document.querySelector<HTMLElement>("[data-site-footer]")!;
    footer.style.setProperty("transition", "none", "important");
    footer.style.setProperty("transform", "none", "important");
  });
  await settled(page);
}
