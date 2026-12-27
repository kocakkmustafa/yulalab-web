import { expect, test } from "@playwright/test";

/** Arabic and Devanagari letters join: spacing pulls them apart. */
const PAGES = ["/ar/projects/braavolabs", "/ar/privacy", "/ar", "/hi/projects/braavolabs"];

for (const url of PAGES) {
  test(`no letter spacing on joined letters: ${url}`, async ({ page }) => {
    await page.goto(url);
    const seen = await page.evaluate(() => {
      const joined = /(?=\p{L})[\p{Script=Arabic}\p{Script=Devanagari}]/u;
      const spaced: string[] = [];
      let texts = 0;
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode as Text;
        const element = node.parentElement;
        if (!element || element.closest("script, style, template") || !joined.test(node.data)) continue;
        texts += 1;
        const spacing = getComputedStyle(element).letterSpacing;
        if (spacing !== "normal" && parseFloat(spacing) !== 0) spaced.push(`${element.tagName} ${spacing} ${node.data.trim().slice(0, 40)}`);
      }
      return { texts, spaced };
    });
    expect(seen.texts).toBeGreaterThan(0);
    expect(seen.spaced).toEqual([]);
  });
}
