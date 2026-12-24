import { expect, test, type Page } from "@playwright/test";

// WEB-008 P1+P2: the first-screen title and the page are visible from the first
// paint (no wait for hydration, no hide-then-show), while route changes, below-
// the-fold entrances and reduced motion behave exactly as before. YL-085: but
// no block in the window stays hidden once the page is at rest.

const HYDRATION_NOISE = /hydrat|did not match|Minified React error|#418|#423|#425|#422/i;

function watchConsole(page: Page) {
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error" && HYDRATION_NOISE.test(message.text())) {
      problems.push(`console: ${message.text()}`);
    }
  });
  return problems;
}

for (const route of ["/en/lab", "/en/manifesto"]) {
test(`first load ${route}: page root does not fade in; title words never drop out after first paint; no hydration warning`, async ({ page }) => {
  const problems = watchConsole(page);
  await page.addInitScript(() => {
    const trace: number[][] = [];
    let start = 0;
    const w = window as unknown as { __wordTrace: number[][]; __wordTraceDone: boolean };
    w.__wordTrace = trace;
    w.__wordTraceDone = false;
    const tick = (now: number) => {
      const words = document.querySelectorAll("main h1 .word");
      if (words.length) {
        if (!start) start = now;
        trace.push(Array.from(words, (word) => parseFloat(getComputedStyle(word).opacity)));
      }
      if (!start || now - start < 2200) requestAnimationFrame(tick);
      else w.__wordTraceDone = true;
    };
    requestAnimationFrame(tick);
  });

  await page.goto(route);
  await expect(page.locator("main h1")).toBeVisible();
  await expect(page.locator("main [data-route-entry]").first()).toHaveAttribute("data-route-entry", "initial");
  await expect(page.locator(".page-enter").first()).toHaveCSS("animation-name", "none");

  await page.waitForFunction(() => (window as unknown as { __wordTraceDone: boolean }).__wordTraceDone);
  const trace = await page.evaluate(() => (window as unknown as { __wordTrace: number[][] }).__wordTrace);
  expect(trace.length).toBeGreaterThan(10);
  const words = trace[0].length;
  expect(words).toBeGreaterThanOrEqual(1);
  for (let i = 0; i < words; i += 1) {
    const series = trace.map((frame) => frame[i]);
    // Rising from the first paint, never visible -> hidden -> visible again.
    for (let f = 1; f < series.length; f += 1) {
      expect(series[f], `word ${i} opacity dropped at frame ${f}: ${series.slice(Math.max(0, f - 2), f + 1).join(" -> ")}`)
        .toBeGreaterThanOrEqual(series[f - 1] - 0.001);
    }
    expect(series.at(-1)).toBe(1);
  }
  // Hydration finished by now; the words were left as rendered (never marked ready).
  await expect(page.locator("main h1 .word.is-ready")).toHaveCount(0);

  expect(problems, "hydration warnings or page errors").toEqual([]);
});
}

// YL-085: the blocks of a product page rise in on scroll; those the first document shows must not go and come back.
for (const { route, width, height } of [
  { route: "/projects/ostinato", width: 412, height: 839 },
  { route: "/en/projects/lifeos", width: 412, height: 839 },
  { route: "/ar/projects/braavolabs", width: 412, height: 839 },
  { route: "/en/projects/ostinato", width: 1280, height: 900 },
]) {
  test(`first load ${route} at ${width} px: the first text is never hidden after the first paint, blocks below still rise in`, async ({ page }) => {
    const problems = watchConsole(page);
    await page.setViewportSize({ width, height });
    await page.addInitScript(() => {
      const w = window as unknown as { __lowest: Record<string, number>; __frames: number };
      w.__lowest = {};
      w.__frames = 0;
      const tick = () => {
        const blocks = document.querySelectorAll("main header .reveal");
        if (blocks.length) w.__frames += 1;
        blocks.forEach((block, i) => {
          if (block.getBoundingClientRect().top >= innerHeight) return;
          w.__lowest[i] = Math.min(w.__lowest[i] ?? 1, parseFloat(getComputedStyle(block).opacity));
        });
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    await page.goto(route);
    // With a pitch section above it the access card lies below the first screen and is armed by the script: from here on the page is live.
    const below = page.locator('[data-testid="product-access"] .reveal');
    await expect(below).toHaveClass(/is-ready/);
    await expect(below).toHaveCSS("opacity", "0");
    await page.waitForTimeout(1200); // longer than the 800 ms entrance
    const { lowest, frames } = await page.evaluate(() => {
      const w = window as unknown as { __lowest: Record<string, number>; __frames: number };
      return { lowest: w.__lowest, frames: w.__frames };
    });
    expect(frames).toBeGreaterThan(10);
    expect(Object.keys(lowest).length, "blocks of the header on the first screen").toBeGreaterThanOrEqual(2);
    for (const [block, opacity] of Object.entries(lowest)) {
      expect(opacity, `block ${block}`).toBe(1);
      // Never armed: a script that is there before the first paint would otherwise start the page without its text.
      await expect(page.locator("main header .reveal").nth(Number(block))).not.toHaveClass(/is-ready/);
    }

    await below.scrollIntoViewIfNeeded();
    await expect(below).toHaveClass(/is-in/);
    await expect(below).toHaveCSS("opacity", "1");
    expect(problems, "hydration warnings or page errors").toEqual([]);
  });
}

test("route change keeps the page fade, and so does returning to the first page", async ({ page }) => {
  const problems = watchConsole(page);
  await page.goto("/en/lab");
  await expect(page.locator("main h1")).toBeVisible();
  await expect(page.locator("main [data-route-entry]").first()).toHaveAttribute("data-route-entry", "initial");

  await page.locator('a[href$="/en/manifesto"]').first().click();
  await expect(page).toHaveURL(/\/en\/manifesto$/);
  await expect(page.locator("main [data-route-entry]").first()).toHaveAttribute("data-route-entry", "nav");
  await expect(page.locator(".page-enter").first()).toHaveCSS("animation-name", "pageIn");

  await page.goBack();
  await expect(page).toHaveURL(/\/en\/lab$/);
  await expect(page.locator("main [data-route-entry]").first()).toHaveAttribute("data-route-entry", "nav");
  await expect(page.locator(".page-enter").first()).toHaveCSS("animation-name", "pageIn");
  expect(problems, "hydration warnings or page errors").toEqual([]);
});

// YL-085: after a click the observer left out the lowest tenth of the window, and what lay there stayed hidden until a scroll.
// The window ends 20 px under the upper edge of the block, wherever the typeface of this machine puts it.
for (const { block, width, silent } of [
  { block: "name", width: 1280, silent: false },
  { block: "introduction", width: 1280, silent: false },
  { block: "introduction", width: 412, silent: false },
  { block: "introduction", width: 412, silent: true },
]) {
  test(`product page reached by a link at ${width} px: the ${block} at the lower edge comes in without a scroll${silent ? ", also when the observer never reports" : ""}`, async ({ page }) => {
    if (silent) await page.addInitScript(() => {
      window.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } } as unknown as typeof IntersectionObserver;
    });
    const last = page.locator("main header .reveal").nth(block === "name" ? 1 : 2);
    await page.setViewportSize({ width, height: 1200 });
    await page.goto("/en/projects/ostinato");
    await page.evaluate(() => document.fonts.ready);
    const top = await last.evaluate((node) => Math.round(node.getBoundingClientRect().top + scrollY));
    expect(top).toBeGreaterThan(300);
    await page.setViewportSize({ width, height: top + 20 });

    await page.goto("/en/projects");
    // The script marks the footer once it runs; an earlier click would load a whole new document.
    await expect(page.locator("[data-reveal-state]").first()).toBeAttached();
    const link = page.locator('main a[href$="/en/projects/ostinato"]').first();
    // From the top of the list the new page never moves, so no block passes the observer's zone by chance. The silent case
    // goes the visitor's way: down to the link, and the page comes up again by itself.
    if (silent) await link.click();
    else await link.evaluate((a: HTMLAnchorElement) => a.click());
    await expect(page).toHaveURL(/\/en\/projects\/ostinato$/);
    await expect(page.locator("main [data-route-entry]").first()).toHaveAttribute("data-route-entry", "nav");
    // Nobody scrolls: the page is at its top or goes there by itself, and then everything on the screen is there and stays there.
    await expect(last).toHaveClass(/is-ready is-in/);
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
    await expect.poll(() => page.locator("main .reveal").evaluateAll((nodes) =>
      nodes.filter((node) => node.getBoundingClientRect().top < innerHeight && getComputedStyle(node).opacity !== "1").length),
    { message: "blocks on the first screen that are not there" }).toBe(0);
    await page.waitForTimeout(1000); // longer than a fade: what is there does not go again
    await expect(last).toHaveCSS("opacity", "1");
  });
}

test("page with only .page-enter (no title words): first load shows it at once", async ({ page }) => {
  const problems = watchConsole(page);
  await page.goto("/en/terms");
  await expect(page.locator("main h1")).toBeVisible();
  await expect(page.locator("main [data-route-entry]").first()).toHaveAttribute("data-route-entry", "initial");
  await expect(page.locator(".page-enter").first()).toHaveCSS("animation-name", "none");
  await expect(page.locator(".page-enter").first()).toHaveCSS("opacity", "1");
  expect(problems, "hydration warnings or page errors").toEqual([]);
});

test("title below the first screen: hidden once hydrated, revealed on scroll (unchanged)", async ({ page }) => {
  // A 100px-high window pushes the title under the fold, as a word block far
  // down a page would be.
  await page.setViewportSize({ width: 1280, height: 100 });
  await page.goto("/en/lab");
  const heading = page.locator("main h1");
  const firstWord = heading.locator(".word").first();
  expect(await heading.evaluate((el) => el.getBoundingClientRect().top)).toBeGreaterThan(100);

  await expect(firstWord).toHaveClass(/is-ready/);
  await expect(firstWord).toHaveCSS("opacity", "0");

  // Scroll the title into the 100px window by hand (html has a 136px
  // scroll-padding-top, which would park scrollIntoView below the window).
  await heading.evaluate((el) => window.scrollTo(0, window.scrollY + el.getBoundingClientRect().top - 20));
  await expect(firstWord).toHaveClass(/is-in/);
  await expect(firstWord).toHaveCSS("opacity", "1");
});

test.describe("reduced motion", () => {
  test.use({ contextOptions: { reducedMotion: "reduce" } });

  test("words and page are opaque at first paint with no animation", async ({ page }) => {
    await page.goto("/en/lab", { waitUntil: "domcontentloaded" });
    const state = await page.evaluate(() => {
      const words = Array.from(document.querySelectorAll("main h1 .word"));
      const root = document.querySelector(".page-enter");
      return {
        words: words.length,
        wordsAnimated: words.filter((w) => getComputedStyle(w).animationName !== "none").length,
        wordsNotOpaque: words.filter((w) => getComputedStyle(w).opacity !== "1").length,
        rootAnimation: root ? getComputedStyle(root).animationName : "missing",
        rootOpacity: root ? getComputedStyle(root).opacity : "missing",
      };
    });
    expect(state.words).toBeGreaterThanOrEqual(1);
    expect(state.wordsAnimated).toBe(0);
    expect(state.wordsNotOpaque).toBe(0);
    expect(state.rootAnimation).toBe("none");
    expect(state.rootOpacity).toBe("1");
    expect(
      await page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running").length),
    ).toBe(0);
  });
});
