import type { Page } from "@playwright/test";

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
