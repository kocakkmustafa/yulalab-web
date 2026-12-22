import { expect, test } from "@playwright/test";

/** YL-079: with both switches off no page asks, links, stores or sends anything of it. */
for (const path of ["/", "/en", "/ar/projects", "/en/projects/lifeos", "/en/contact"]) {
  test(`${path}: no question, no link, no cookie, no message`, async ({ page }) => {
    const asked: string[] = [];
    page.on("request", (request) => {
      if (/\/api\/(events|field-speed)/.test(request.url())) asked.push(request.url());
    });
    await page.addInitScript(() => Object.defineProperty(navigator, "webdriver", { get: () => false }));
    await page.goto(path);
    await expect(page.locator("footer")).toHaveCount(1);
    await page.waitForTimeout(400);
    await expect(page.locator("[data-measurement-panel], [data-measurement-choice]")).toHaveCount(0);
    expect(await page.content()).not.toMatch(/yula_count_|events\/opt-out/);
    expect((await page.context().cookies()).filter((cookie) => cookie.name.startsWith("yula_"))).toEqual([]);
    expect(await page.evaluate(() => Object.keys(sessionStorage).filter((key) => /^yula\.(session|utm)$/.test(key)))).toEqual([]);
    expect(asked).toEqual([]);
  });
}
