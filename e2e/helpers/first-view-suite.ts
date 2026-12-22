import { expect, test, type Browser, type Page } from "@playwright/test";
import { expectPrimaryLink, expectServerHtml, expectTitle, FIRST_VIEW_LOCALES, PHONE_CONTEXT, primaryLinkOf } from "./first-view";

const SLOW_SCRIPT_MS = 6_000;

// Known red, flag off (YL-041a finding, a layout matter and so a design decision, not changed here): the title block
// (a lone h1 with 128 px of top padding) is followed by scene 1's own heading and paragraphs, so the first call to
// action of scene 1 starts at y = 1028 px (tr), 1028 (en) and 969 (de) on a 390x844 phone, below the first screen.
// Arabic is shorter: its link starts inside the screen but ends at y = 863 px, 19 px past the bottom. `test.fail` is only on the LINK tests, so the title checks stay real. A fixed link turns
// the test red, which is the signal to delete the line.
const BELOW_THE_FOLD = "flag-off primary link (scene 1 CTA) is not fully inside the first phone screen";
const belowTheFold = (mode: string) => mode === "3D off";

// Known red, flag on (YL-041a finding, outside the allowed edit scope): the server HTML renders the linear document
// with `display:none` while `loaderVisible` starts true (src/components/experience/YulaExperience.tsx:241 and :783)
// and shows the full-screen loader instead. Only the <noscript> rule (:771-776) reveals it, so with JavaScript on and
// the scripts slow, the h1 and the link stay hidden.
const HIDDEN_UNTIL_HYDRATION = "YulaExperience.tsx:783 hides the server-rendered linear document until hydration";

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
            await expectTitle(page, lang, dir);
          });
        });

        test("without JavaScript: the primary link is in the first screen, usable, and a tap follows it", async ({ browser }) => {
          test.fail(belowTheFold(mode), BELOW_THE_FOLD);
          await withoutJavaScript(browser, lang, async (page) => {
            await page.goto(path, { waitUntil: "domcontentloaded" });
            await expectPrimaryLink(page);
            const href = await primaryLinkOf(page).getAttribute("href");
            await primaryLinkOf(page).click();
            expect(await page.evaluate(() => location.hash), "the tap followed the link").toBe(href);
          });
        });

        test(`every external script held back ${SLOW_SCRIPT_MS / 1000} s: the title is already visible`, async ({ browser }) => {
          test.fail(mode === "3D on", HIDDEN_UNTIL_HYDRATION);
          await withSlowScripts(browser, lang, async (page, scriptsDone) => {
            await page.goto(path, { waitUntil: "domcontentloaded" });
            await expectTitle(page, lang, dir);
            expect(scriptsDone(), "no script had finished when the title was checked").toBe(0);
          });
        });

        test(`every external script held back ${SLOW_SCRIPT_MS / 1000} s: the primary link is already in the first screen and usable`, async ({ browser }) => {
          test.fail(mode === "3D on" || belowTheFold(mode), mode === "3D on" ? HIDDEN_UNTIL_HYDRATION : BELOW_THE_FOLD);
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
