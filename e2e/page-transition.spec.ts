import { expect, test, type Page } from "@playwright/test";

/**
 * A client navigation builds the new page exactly once: no second copy about a second later, so what a visitor types
 * (or the receipt of a sent form) stays. Watched from before the click, because under reduced motion two builds are
 * only a few milliseconds apart.
 */
const HEADING = "#main-content h1";
type Watch = { builds: Element[] };

async function watchBuilds(page: Page, path: string) {
  await page.evaluate(
    ([selector, target]) => {
      const watch: Watch = { builds: [] };
      (window as unknown as { __watch: Watch }).__watch = watch;
      let last = document.querySelector(selector);
      new MutationObserver(() => {
        const heading = document.querySelector(selector);
        if (!heading || heading === last || window.location.pathname !== target) return;
        last = heading;
        watch.builds.push(heading);
      }).observe(document.body, { childList: true, subtree: true });
    },
    [HEADING, path] as const,
  );
}

async function expectBuiltOnce(page: Page) {
  await page.waitForFunction(() => (window as unknown as { __watch: Watch }).__watch.builds.length > 0);
  await page.waitForTimeout(2000); // the old second build came after the 1.0 s exit
  const seen = await page.evaluate((selector) => {
    const { builds } = (window as unknown as { __watch: Watch }).__watch;
    const heading = document.querySelector(selector);
    const wrapper = document.querySelector<HTMLElement>("#main-content > [data-route-entry]")!;
    return { builds: builds.length, same: heading === builds[0], opacity: getComputedStyle(wrapper).opacity };
  }, HEADING);
  expect(seen).toEqual({ builds: 1, same: true, opacity: "1" });
}

async function toContact(page: Page) {
  const link = page.locator('[data-site-footer="true"] a[href="/en/contact"]:visible').first();
  await link.scrollIntoViewIfNeeded();
  await watchBuilds(page, "/en/contact");
  await link.click({ noWaitAfter: true });
}

for (const reducedMotion of ["no-preference", "reduce"] as const) {
  test.describe(`page transition, motion: ${reducedMotion}`, () => {
    test.use({ contextOptions: { reducedMotion } });

    test("an inner link builds the new page once", async ({ page }) => {
      await page.goto("/en/projects", { waitUntil: "networkidle" });
      await toContact(page);
      await expectBuiltOnce(page);
      await expect(page.locator("#main-content")).toBeFocused();
    });
  });
}

test("Back builds the earlier page once", async ({ page }) => {
  await page.goto("/en/projects", { waitUntil: "networkidle" });
  await toContact(page);
  await expectBuiltOnce(page);
  await watchBuilds(page, "/en/projects");
  await page.goBack();
  await expectBuiltOnce(page);
});
