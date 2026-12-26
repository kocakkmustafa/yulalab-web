import { expect, test, type Page } from "@playwright/test";
import { ACTIVE_STAGE, DESKTOP, LOCALES, openScene, prepare, SCENE_MOMENTS, showWeak, weakTexts } from "./helpers/everyone";

// YL-085 (question 57): a product picture that does not load leaves a plain dark ground behind the text of the product wall.
// Without it the light theme showed white text on a near-white room. The rules of contrast are those of experience-everyone-contrast.spec.ts.

const [, EN, AR] = LOCALES;
const WALL = SCENE_MOMENTS[1];
/** The product in front at this moment, the third of the wall. */
const FRONT = "ostinato";

async function block(page: Page, pictures: RegExp) {
  const refused: string[] = [];
  await page.route((url) => pictures.test(decodeURIComponent(url.href)), (route) => {
    refused.push(route.request().url());
    return route.abort();
  });
  return refused;
}

const ALL = /\/projects\/[a-z]+\/[^?]*\.(?:png|webp|avif|jpe?g)/;
for (const { name, lang, theme, pictures } of [
  { name: "every picture missing", lang: AR, theme: "light", pictures: ALL },
  { name: "every picture missing", lang: EN, theme: "dark", pictures: ALL },
  { name: "only the picture in front missing", lang: EN, theme: "light", pictures: new RegExp(`/projects/${FRONT}/`) },
] as const) {
  test(`the product wall is readable, ${name} · ${lang.locale} · ${theme}`, async ({ page }) => {
    test.setTimeout(180_000);
    await page.emulateMedia({ colorScheme: "light" });
    await page.setViewportSize(DESKTOP);
    await prepare(page, theme);
    const refused = await block(page, pictures);
    await openScene(page, lang, WALL);
    expect(refused.length, "pictures were asked for and refused").toBeGreaterThan(0);
    await expect(page.locator(ACTIVE_STAGE).getByRole("heading", { name: "Ostinato" }), "the product in front").toBeVisible();
    const { inside, weak } = await weakTexts(page, ACTIVE_STAGE);
    expect(inside, "the stage's own text is measured").toBeGreaterThan(0);
    expect(showWeak(weak)).toEqual([]);
  });
}
