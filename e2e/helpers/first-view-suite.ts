import { expect, test, type Browser, type Page } from "@playwright/test";
import { expectPrimaryLink, expectServerHtml, expectTitle, FIRST_VIEW_LOCALES, PHONE_CONTEXT, primaryLinkOf } from "./first-view";

const SLOW_SCRIPT_MS = 6_000;

async function withSlowScripts(browser: Browser, lang: string, run: (page: Page, scriptsDone: () => number) => Promise<void>) {
  const context = await browser.newContext({ ...PHONE_CONTEXT, locale: lang });
  const timers: NodeJS.Timeout[] = [];
  try {
    const page = await context.newPage();
    let done = 0;
    // External scripts only; the inline theme and payload scripts of the document still run.
    await page.route(/\/_next\/static\/.*\.js(\?|$)/, (route) => {
      timers.push(setTimeout(() => void route.continue().then(() => (done += 1)).catch(() => {}), SLOW_SCRIPT_MS));
    });
    await run(page, () => done);
  } finally {
    timers.forEach(clearTimeout);
    await context.close();
  }
}

/** The style sheets named in the HTML are there: before that nothing is painted, and what is measured then nobody sees. */
async function stylesThere(page: Page) {
  await expect.poll(() => page.evaluate(() => [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')].filter((link) => !link.sheet).length), "style sheets still on their way").toBe(0);
}

async function withoutJavaScript(browser: Browser, lang: string, run: (page: Page) => Promise<void>) {
  const context = await browser.newContext({ ...PHONE_CONTEXT, javaScriptEnabled: false, locale: lang });
  try {
    await run(await context.newPage());
  } finally {
    await context.close();
  }
}

/**
 * Slice a of YL-041. Registered by two spec files so one definition runs against both builds
 * (`production` = flag off, `w8-regression` = flag on). `mode` only names the tests.
 */
export function defineFirstViewSuite(mode: "3D off" | "3D on") {
  test.describe(`first view on a phone, ${mode}`, () => {
    for (const { locale, path, lang, dir } of FIRST_VIEW_LOCALES) {
      test.describe(locale, () => {
        test("server HTML carries the title and the primary link", async ({ request }) => {
          await expectServerHtml(await (await request.get(path)).text(), lang, dir);
        });

        test("without JavaScript: the title is visible in the first screen", async ({ browser }) => {
          await withoutJavaScript(browser, lang, async (page) => {
            await page.goto(path, { waitUntil: "domcontentloaded" });
            await stylesThere(page);
            await expectTitle(page, lang, dir);
          });
        });

        test("without JavaScript: the primary link is in the first screen, usable, and a tap follows it", async ({ browser }) => {
          await withoutJavaScript(browser, lang, async (page) => {
            await page.goto(path, { waitUntil: "domcontentloaded" });
            await stylesThere(page);
            await expectPrimaryLink(page);
            const href = await primaryLinkOf(page).getAttribute("href");
            await primaryLinkOf(page).click();
            expect(await page.evaluate(() => location.hash), "the tap followed the link").toBe(href);
          });
        });

        test(`every external script held back ${SLOW_SCRIPT_MS / 1000} s: the title is already visible`, async ({ browser }) => {
          await withSlowScripts(browser, lang, async (page, scriptsDone) => {
            await page.goto(path, { waitUntil: "domcontentloaded" });
            await expectTitle(page, lang, dir);
            expect(scriptsDone(), "no script had finished when the title was checked").toBe(0);
          });
        });

        test(`every external script held back ${SLOW_SCRIPT_MS / 1000} s: the primary link is already in the first screen and usable`, async ({ browser }) => {
          await withSlowScripts(browser, lang, async (page, scriptsDone) => {
            await page.goto(path, { waitUntil: "domcontentloaded" });
            await expectPrimaryLink(page);
            expect(scriptsDone(), "no script had finished when the link was checked").toBe(0);
          });
        });
      });
    }
  });
}
