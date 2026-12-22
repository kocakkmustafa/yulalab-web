import { expect, test } from "@playwright/test";

// WEB-008 (built output): IBM Plex Mono is not preloaded, its stack starts with the two Yula
// fallback faces, and Arabic text in mono elements is not set in Courier New.
// Kept in its own file: the CI gate counts exactly three specs in tailwind-migration.spec.ts.
test("mono font: only the language's own Hanken files preloaded and served, Yula fallback stack, Arabic not in Courier New", async ({ page, context }) => {
  // YL-041b: the preloaded typeface files per language, each really served as a font with the long cache rule.
  const preloaded = () => page.locator('link[rel="preload"][as="font"]').evaluateAll((links) => links.map((l) => l.getAttribute("href") ?? ""));
  await page.goto("/");
  const turkish = await preloaded();
  expect(turkish.map((href) => href.replace(/-[0-9a-f]{12}\.woff2$/, ""))).toEqual(["/brand/fonts/hanken-grotesk-latin", "/brand/fonts/hanken-grotesk-latin-ext"]);
  for (const href of turkish) {
    const answer = await page.request.get(href);
    expect(answer.status(), href).toBe(200);
    expect(answer.headers()["cache-control"], href).toBe("public, max-age=31536000, immutable");
    expect((await answer.body()).subarray(0, 4).toString("latin1"), href).toBe("wOF2");
  }
  await page.goto("/en");
  expect(await preloaded()).toEqual([turkish[0]]);
  // The face in the style sheet is the preloaded file: loaded, and not fetched a second time under another address.
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => Array.from(document.fonts).filter((f) => /^["']?Hanken Grotesk["']?$/.test(f.family) && f.status === "loaded").length)).toBeGreaterThan(0);
  expect(await page.evaluate(() => performance.getEntriesByType("resource").map((r) => new URL(r.name).pathname).filter((p) => /hanken/i.test(p)))).toEqual([turkish[0]]);
  const stack = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--font-mono").trim());
  expect(stack).toMatch(/^["']?IBM Plex Mono["']?\s*,\s*["']?Yula Mono Fallback["']?\s*,\s*["']?Yula Mono Glyph Fallback["']?\s*,\s*ui-monospace\s*,\s*monospace$/);

  await page.goto("/ar");
  expect(await preloaded()).toEqual([]);
  await page.evaluate(() => document.fonts.ready);
  const marked = await page.evaluate(() => {
    let n = 0;
    for (const el of Array.from(document.querySelectorAll("body *"))) {
      const own = Array.from(el.childNodes).some((c) => c.nodeType === 3 && /[؀-ۿ]/.test(c.textContent ?? ""));
      if (own && /Yula Mono Fallback/.test(getComputedStyle(el).fontFamily)) { el.setAttribute("data-ar-mono", String(n++)); }
    }
    return n;
  });
  expect(marked).toBeGreaterThan(0);
  // Platform independent (the CDP check below cannot fail on a runner whose Courier substitute has
  // no Arabic glyphs): the fallback face's own unicode-range must not contain Arabic.
  const fallbackRange = await page.evaluate(() => {
    const f = Array.from(document.fonts).find((x) => /Yula Mono Fallback$/.test(x.family.replace(/["']/g, "")));
    return f ? f.unicodeRange : null;
  });
  expect(fallbackRange).not.toBeNull();
  const fallbackPoints: Array<[number, number]> = fallbackRange!.split(",").map((part) => {
    const m = part.trim().match(/^U\+([0-9A-Fa-f]+)(?:-([0-9A-Fa-f]+))?$/);
    expect(m, `bad unicode-range token "${part.trim()}"`).not.toBeNull();
    const lo = parseInt(m![1], 16);
    return [lo, m![2] ? parseInt(m![2], 16) : lo];
  });
  // The same three blocks as tests/font-preload-decision.test.ts (ARABIC_BLOCKS): Hebrew-Arabic-Syriac-Thaana-
  // Arabic Extended (U+0590-08FF), Arabic Presentation Forms-A (U+FB1D-FDFF) and -B (U+FE70-FEFE).
  const arabicBlocks: Array<[number, number]> = [[0x0590, 0x08ff], [0xfb1d, 0xfdff], [0xfe70, 0xfefe]];
  for (const [blockLo, blockHi] of arabicBlocks) {
    expect(fallbackPoints.filter(([lo, hi]) => lo <= blockHi && hi >= blockLo), `fallback range meets U+${blockLo.toString(16)}-${blockHi.toString(16)}`).toEqual([]);
  }
  const cdp = await context.newCDPSession(page);
  await cdp.send("DOM.enable");
  await cdp.send("CSS.enable");
  const { root } = await cdp.send("DOM.getDocument", { depth: 0 });
  const { nodeIds } = await cdp.send("DOM.querySelectorAll", { nodeId: root.nodeId, selector: "[data-ar-mono]" });
  const families = new Set<string>();
  for (const nodeId of nodeIds) {
    const { fonts } = await cdp.send("CSS.getPlatformFontsForNode", { nodeId });
    for (const f of fonts) families.add(f.familyName);
  }
  expect([...families].filter((name) => /Courier New|Liberation Mono|Cousine/.test(name))).toEqual([]);
});
