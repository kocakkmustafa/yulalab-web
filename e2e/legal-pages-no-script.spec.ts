import { expect, test, type Page } from "@playwright/test";
import { TURKISH_STATIC_PAGES } from "../scripts/cloudflare-turkish-pages.mjs";
import { SUPPORTED_LOCALES } from "../src/i18n/locales";

// YL-035: the legal, support, accessibility and account deletion pages with scripts off, in every language:
// the whole text can be read and the support address can be selected and copied.
// turkish-ready-pages.spec.ts checks the Turkish HTML itself; here a browser shows the pages.

const ADDRESS = "support@yulalab.com";
/** Scripts that write the same text with far fewer characters (0.34 of Turkish or more; the others 0.86 or more). */
const SHORT_SCRIPTS: readonly string[] = ["zh-Hans", "ja", "ko"];
const at = (locale: string, url: string) => (locale === "tr" ? url : `/${locale}${url}`);

/** The account deletion request form exists only in a build with open forms, and its states are its own tests' part. */
const FORM = "form, [data-account-deletion-request]";

/** How much text the main part holds, how it is divided, and its longer pieces, without those marked as another language (earlier versions). */
const readMain = (page: Page) => page.locator("main").evaluate((main, form) => {
  const copy = main.cloneNode(true) as HTMLElement;
  copy.querySelectorAll(`script, style, noscript, ${form}`).forEach((el) => el.remove());
  return {
    length: (copy.textContent ?? "").replace(/\s+/g, " ").trim().length,
    parts: ["h1", "h2", "h3", "p", "li", "details"].map((tag) => `${tag} ${copy.querySelectorAll(tag).length}`).join(", "),
    pieces: [...copy.querySelectorAll("p, li")].filter((el) => !el.closest("[lang]")).map((el) => el.textContent!.replace(/\s+/g, " ").trim()).filter((piece) => piece.length > 30),
  };
}, FORM);

/** Text of the main part that a sighted visitor cannot see. Closed questions are opened first. */
const unseen = (page: Page) => page.locator("main").evaluate((main, form) => {
  main.querySelectorAll("details").forEach((el) => { el.open = true; });
  const found: string[] = [];
  const walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const parent = walker.currentNode.parentElement!;
    const text = walker.currentNode.textContent!.trim();
    if (!text || parent.closest(`script, style, noscript, svg, ${form}`)) continue;
    if (!parent.checkVisibility({ opacityProperty: true, visibilityProperty: true })) found.push(text.slice(0, 60));
  }
  return found;
}, FORM);

/** What the clipboard would get when the visitor selects the shown address: once per place that shows it. */
const copied = (page: Page, area: string) => page.locator(area).evaluate((root, address) => {
  const ranges: Range[] = [];
  const add = (fill: (range: Range) => void) => {
    const range = document.createRange();
    fill(range);
    ranges.push(range);
  };
  // An address as its own link may be split by a <wbr>; one inside a sentence is one piece of text.
  root.querySelectorAll('a[href^="mailto:"]').forEach((link) => {
    if (link.textContent!.trim() === address && link.checkVisibility()) add((range) => range.selectNodeContents(link));
  });
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const start = node.textContent!.indexOf(address);
    if (start < 0 || !node.parentElement!.checkVisibility()) continue;
    add((range) => {
      range.setStart(node, start);
      range.setEnd(node, start + address.length);
    });
  }
  return ranges.map((range) => {
    const selection = getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    return selection.toString().trim();
  });
}, ADDRESS);

test.use({ javaScriptEnabled: false });

for (const [url, where] of Object.entries(TURKISH_STATIC_PAGES)) {
  test(`${url} shows its whole text and a copyable address without script, in every language`, async ({ page }) => {
    test.setTimeout(180_000);
    await page.goto(url);
    const turkish = await readMain(page);
    /** Which language showed a piece of text first: a page in the wrong language repeats the pieces of another one. */
    const first = new Map<string, string>();

    for (const locale of SUPPORTED_LOCALES) {
      const address = at(locale, url);
      const answer = await page.goto(address);
      expect(answer?.status(), address).toBe(200);
      await expect(page.locator("html"), address).toHaveAttribute("lang", locale);
      await expect(page.locator("main h1"), address).toBeVisible();

      const text = await readMain(page);
      expect(text.parts, `${address}: the same parts as the Turkish page`).toBe(turkish.parts);
      expect(text.length / turkish.length, `${address}: length against the Turkish text`).toBeGreaterThan(SHORT_SCRIPTS.includes(locale) ? 0.25 : 0.7);
      expect(text.pieces.length, `${address}: pieces of text to compare`).toBeGreaterThan(0);
      const repeated = text.pieces.filter((piece) => (first.get(piece) ?? locale) !== locale);
      expect(repeated.length / text.pieces.length, `${address}: text of another language (${first.get(repeated[0] ?? "")})`).toBeLessThan(0.2);
      for (const piece of text.pieces) if (!first.has(piece)) first.set(piece, locale);
      // Polled: the entrance of titles is CSS and takes a moment.
      await expect.poll(() => unseen(page), { message: `${address}: text that stays invisible` }).toEqual([]);

      const got = await copied(page, where === "main" ? "main" : "body");
      expect(got.length, `${address}: shows the support address`).toBeGreaterThan(0);
      expect([...new Set(got)], `${address}: the address as copied`).toEqual([ADDRESS]);
    }
  });
}

test("a question on the support page opens without script", async ({ page }) => {
  await page.goto("/support");
  const questions = page.locator("main details");
  const closed = await questions.evaluateAll((all) => all.findIndex((el) => !(el as HTMLDetailsElement).open));
  expect(closed, "a closed question").toBeGreaterThanOrEqual(0);
  // By its place, not by "closed": that would find the next question after the click.
  const question = questions.nth(closed);
  await question.locator("summary").click();
  await expect(question).toHaveAttribute("open", "");
});
