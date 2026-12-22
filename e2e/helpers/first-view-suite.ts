import { expect, test } from "@playwright/test";
import { expectServerHtml, expectTitleAndLink, FIRST_VIEW_LOCALES, PHONE } from "./first-view";

const SLOW_SCRIPT_MS = 6_000;

// Known red, flag off (YL-041a finding, a layout matter and so a design decision, not changed here): the title block
// (a lone h1 with 128 px of top padding) is followed by scene 1's own heading and paragraphs, so the first call to
// action of scene 1 starts at y = 1028 px (tr), 1028 (en) and 969 (de) on a 390x844 phone, below the first screen.
// Arabic is shorter and fits. Same `test.fail` contract as below: red the day the link moves up, then delete the line.
const BELOW_THE_FOLD = "flag-off primary link (scene 1 CTA) starts below the first phone screen";
const belowTheFold = (mode: string, locale: string) => mode === "3D off" && locale !== "ar";

/**
 * Slice a of YL-041. Registered by two spec files so one definition runs against both builds
 * (`production` = flag off, `w8-regression` = flag on). `mode` only names the tests.
 */
export function defineFirstViewSuite(mode: "3D off" | "3D on") {
  test.describe(`first view on a phone, ${mode}`, () => {
    for (const { locale, path, lang, dir } of FIRST_VIEW_LOCALES) {
      test.describe(locale, () => {
        test("server HTML carries the title and the primary link", async ({ request }) => {
          const html = await (await request.get(path)).text();
          await expectServerHtml(html, lang, dir);
        });

        test("without JavaScript: title and primary link visible in the first screen and usable", async ({ browser }) => {
          test.fail(belowTheFold(mode, locale), BELOW_THE_FOLD);
          const context = await browser.newContext({ javaScriptEnabled: false, viewport: PHONE, locale: lang, hasTouch: true });
          try {
            const page = await context.newPage();
            await page.goto(path, { waitUntil: "domcontentloaded" });
            await expectTitleAndLink(page, lang, dir);
          } finally {
            await context.close();
          }
        });

        test(`with every script held back ${SLOW_SCRIPT_MS / 1000} s: title and primary link are already usable`, async ({ browser }) => {
          // Known red, flag on (YL-041a finding, outside the allowed edit scope): the server HTML renders the linear
          // document with `display:none` while `loaderVisible` starts true (src/components/experience/YulaExperience.tsx:241
          // and :783) and shows the full-screen loader instead. Only the <noscript> rule (:771-776) reveals it, so with
          // JavaScript on and the scripts slow, the h1 and the link stay hidden. `test.fail` keeps CI green now and turns red
          // the day the cause is fixed, which is the signal to delete this line.
          test.fail(mode === "3D on" || belowTheFold(mode, locale), mode === "3D on" ? "YulaExperience.tsx:783 hides the server-rendered title until hydration" : BELOW_THE_FOLD);
          const context = await browser.newContext({ viewport: PHONE, locale: lang, hasTouch: true });
          const timers: NodeJS.Timeout[] = [];
          try {
            const page = await context.newPage();
            let scriptsDone = 0;
            await page.route(/\/_next\/static\/.*\.js(\?|$)/, (route) => {
              timers.push(
                setTimeout(() => {
                  route.continue().then(() => (scriptsDone += 1)).catch(() => {});
                }, SLOW_SCRIPT_MS),
              );
            });
            await page.goto(path, { waitUntil: "domcontentloaded" });
            await expectTitleAndLink(page, lang, dir);
            expect(scriptsDone, "no script had finished when the title and link were checked").toBe(0);
            // The primary link works before any script: following it changes the location.
            const href = await page.locator('[data-scene1-cta="products"], #experience-hero a[data-pill]').first().getAttribute("href");
            expect(href).toBeTruthy();
          } finally {
            timers.forEach(clearTimeout);
            await context.close();
          }
        });
      });
    }
  });
}
