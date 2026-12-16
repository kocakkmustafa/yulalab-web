import { expect, test } from "@playwright/test";

// Compare observable v3 layout/style behavior against the real built CSS.
// These controls supplement the unchanged route, product and accessibility suites.
for (const viewport of [{ width: 1280, height: 900 }, { width: 320, height: 800 }]) {
  test(`legal layout retains sibling spacing and resets at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto("/en/privacy/motion");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    const styles = await page.evaluate(() => {
      const host = document.createElement("div");
      host.className = "space-y-8";
      host.innerHTML = '<p>First</p><p hidden>Hidden</p><p>Last</p>';
      document.body.append(host);
      const first = getComputedStyle(host.children[0]);
      const hidden = getComputedStyle(host.children[1]);
      const last = getComputedStyle(host.children[2]);
      const button = document.createElement("button");
      button.textContent = "Fixture";
      document.body.append(button);
      const result = {
        firstMarginTop: first.marginTop, firstMarginBottom: first.marginBottom,
        lastMarginTop: last.marginTop, lastMarginBottom: last.marginBottom,
        hiddenDisplay: hidden.display, buttonCursor: getComputedStyle(button).cursor,
        bodyFont: getComputedStyle(document.body).fontFamily,
        rootFontSize: getComputedStyle(document.documentElement).fontSize,
        pageOverflows: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      };
      host.remove();
      button.remove();
      return result;
    });
    expect(styles.rootFontSize).toBe("16px");
    expect(styles.firstMarginTop).toBe("0px");
    expect(styles.firstMarginBottom).toBe("0px");
    expect(styles.lastMarginTop).toBe("32px");
    expect(styles.lastMarginBottom).toBe("0px");
    expect(styles.hiddenDisplay).toBe("none");
    expect(styles.buttonCursor).toBe("pointer");
    expect(styles.bodyFont).not.toContain("var(");
    expect(styles.bodyFont).toMatch(/Hanken/);
    expect(styles.pageOverflows).toBe(false);
  });
}

// WEB-008 (built output): IBM Plex Mono is not preloaded, its stack starts with the two Yula
// fallback faces, and Arabic text in mono elements is not set in Courier New.
test("mono font: 3 preloaded font files, Yula fallback stack, Arabic not in Courier New", async ({ page, context }) => {
  await page.goto("/en");
  expect(await page.locator('link[rel="preload"][as="font"]').count()).toBe(3);
  const stack = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--font-mono").trim());
  expect(stack).toMatch(/^["']?IBM Plex Mono["']?\s*,\s*["']?Yula Mono Fallback["']?\s*,\s*["']?Yula Mono Glyph Fallback["']?\s*,\s*ui-monospace\s*,\s*monospace$/);

  await page.goto("/ar");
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
  expect(fallbackPoints.filter(([lo, hi]) => lo <= 0x06ff && hi >= 0x0600)).toEqual([]);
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

test("status colors, font variables, gradients and focus transitions retain their behavior", async ({ page }) => {
  // Dark palette values; the light theme deliberately remaps status colours for contrast.
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/en/support");
  const styles = await page.evaluate(() => {
    const host = document.createElement("div");
    // Status pills no longer use the green/amber pair (founder decision
    // 2026-10-31); the lapsed-claim amber is the status colour still in use.
    host.innerHTML = '<span class="text-amber-300/90">A</span><span class="text-ink-300">B</span>' +
      '<span class="font-display">Display</span><span class="font-mono">Mono</span>' +
      // Tailwind yalnız kaynakta geçen sınıfı üretir; bu sınıflar ProjectCard.tsx'te kullanılıyor (WEB-069: YulaBanner silindi).
      '<div class="bg-gradient-to-t from-black/60 via-black/10 to-black/30">Gradient</div>' +
      '<button class="transition-colors focusable">Focus</button>';
    document.body.append(host);
    const read = (index: number) => getComputedStyle(host.children[index]);
    const button = host.children[5] as HTMLButtonElement;
    button.focus();
    // Chrome serialises an alpha Tailwind colour as oklab(); paint it to read sRGB.
    const toRgb = (color: string) => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const context = canvas.getContext("2d")!;
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      return Array.from(context.getImageData(0, 0, 1, 1).data.slice(0, 3));
    };
    const result = {
      amber: toRgb(read(0).color), emerald: read(1).color,
      displayFont: read(2).fontFamily, monoFont: read(3).fontFamily,
      gradient: read(4).backgroundImage,
      transition: read(5).transitionProperty,
      outlineStyle: read(5).outlineStyle, outlineWidth: read(5).outlineWidth,
    };
    host.remove();
    return result;
  });
  const [red, green, blue] = styles.amber;
  expect(Math.abs(red - 252) + Math.abs(green - 211) + Math.abs(blue - 77)).toBeLessThanOrEqual(6);
  expect(styles.emerald).not.toBe("rgb(0, 0, 0)");
  expect(styles.displayFont).not.toContain("var(");
  expect(styles.displayFont).toMatch(/Hanken/);
  expect(styles.monoFont).not.toContain("var(");
  expect(styles.monoFont).toMatch(/IBM Plex|monospace/);
  expect(styles.gradient).toContain("linear-gradient(");
  expect(styles.gradient).toContain("to top");
  expect(styles.gradient).toContain("srgb");
  expect(styles.transition).toBe("color, background-color, border-color, text-decoration-color, fill, stroke");
  expect(styles.outlineStyle).toBe("solid");
  expect(styles.outlineWidth).toBe("2px");
});
