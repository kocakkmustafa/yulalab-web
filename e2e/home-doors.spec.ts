import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.route("**/*", (route) => {
    const host = new URL(route.request().url()).hostname;
    return ["localhost", "127.0.0.1"].includes(host) ? route.continue() : route.abort();
  });
});

// WEB-UX-05d. Here only the href attribute of these doors is checked; the last tests of this file open `/tr/contact#yollar`.
const DOOR_HREFS = ["/tr/projects", "/tr/consulting", "/tr/contact#yollar", "/tr/lab", "/tr/transparency"];

test.describe("home doors strip", () => {
  test.use({ viewport: { width: 1440, height: 900 }, locale: "tr-TR" });

  test("strip sits after the journey, outside YulaExperience, with four doors and real hrefs", async ({ page }) => {
    await page.goto("/tr");
    const strip = page.locator("#scene-7-start [data-home-doors]");
    await expect(strip).toHaveCount(1);
    await expect(page.locator("[data-yula-experience] [data-home-doors]")).toHaveCount(0);
    const order = await page.evaluate(() => {
      const journey = document.querySelector("[data-yula-experience]");
      const doors = document.querySelector("[data-home-doors]");
      return !!journey && !!doors && !!(journey.compareDocumentPosition(doors) & Node.DOCUMENT_POSITION_FOLLOWING);
    });
    expect(order).toBe(true);
    await expect(strip.locator("[data-home-door]")).toHaveCount(4);
    const hrefs = await strip.locator("a").evaluateAll((els) => els.map((e) => e.getAttribute("href")));
    expect(hrefs).toEqual(DOOR_HREFS);
    expect(hrefs.join(" ")).not.toMatch(/\/start|mailto|studio/);
    // The scene anchor contract is untouched.
    await expect(page.locator("section#scene-7-start")).toHaveCount(1);
    for (const id of ["scene-1-identity", "scene-3-products", "scene-6-trust"]) {
      await expect(page.locator(`section#${id}`)).toHaveCount(1);
    }
  });

  test("links do not prefetch (plain anchors)", async ({ page }) => {
    await page.goto("/tr");
    const links = page.locator("#scene-7-start [data-home-doors] a");
    expect(await links.count()).toBe(5);
    expect(await links.evaluateAll((els) => els.filter((e) => e.hasAttribute("data-nimg") || e.getAttribute("rel") === "prefetch").length)).toBe(0);
  });
});

// Runs in CI. Runners only expose software WebGL, where the product serves its
// static fallback and draws no opening card; the four @hardware-webgl tests
// below need the card. This is the user-side proof of that path: without a
// usable WebGL context the opening never holds the visitor, and the doors are
// visible and clickable within a bounded time. The context is withheld in the
// page so the result is the same on a GPU machine and on a runner.
test.describe("no WebGL: the opening never holds the visitor", () => {
  test.use({ viewport: { width: 1440, height: 900 }, locale: "tr-TR" });

  test("home opens without a card, the four doors are visible and a door link navigates", async ({ page }) => {
    await page.addInitScript(() => {
      const original = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, id: string, ...rest: unknown[]) {
        if (/^(experimental-)?webgl2?$/.test(id)) return null;
        return (original as (...a: unknown[]) => unknown).call(this, id, ...rest);
      } as typeof HTMLCanvasElement.prototype.getContext;
    });
    await page.goto("/tr");
    const root = page.locator("[data-yula-experience]");
    // Bounded, far below the 30 s the card tests wait for it: nothing is waiting on a loader.
    await expect(root).toHaveAttribute("data-loader-visible", "false", { timeout: 8_000 });
    await expect(page.locator("[data-yula-loader]")).toHaveCount(0);
    await expect(page.locator("[data-yula-loader-skip]")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.style.overflow)).not.toBe("hidden");

    const doors = page.locator("#scene-7-start [data-home-door]");
    await expect(doors).toHaveCount(4);
    await doors.first().scrollIntoViewIfNeeded();
    for (let index = 0; index < 4; index++) await expect(doors.nth(index)).toBeVisible({ timeout: 8_000 });
    const link = page.locator("#scene-7-start [data-home-doors] a[href='/tr/projects']").first();
    await expect(link).toBeVisible();
    await link.click();
    await expect(page).toHaveURL(/\/projects$/, { timeout: 15_000 });
  });
});

test.describe("loader skip", () => {
  test.use({ viewport: { width: 1440, height: 900 }, locale: "tr-TR" });

  test("Tab reaches 'Girişi atla', focus is visible and Enter hands the page over", { tag: "@hardware-webgl" }, async ({ page }) => {
    await page.goto("/tr");
    const skip = page.locator("[data-yula-loader-skip]");
    await expect(skip).toBeVisible({ timeout: 30_000 });
    await expect(skip).toHaveText("Girişi atla");
    for (let i = 0; i < 40 && !(await skip.evaluate((el) => el === document.activeElement)); i++) {
      await page.keyboard.press("Tab");
    }
    await expect(skip).toBeFocused();
    const outline = await skip.evaluate((el) => getComputedStyle(el).outlineStyle);
    expect(outline).toBe("solid");
    await page.keyboard.press("Enter");
    const root = page.locator("[data-yula-experience]");
    await expect(root).toHaveAttribute("data-loader-visible", "false", { timeout: 45_000 });
    await expect(page.locator("[data-yula-loader]")).toHaveCount(0);
    await expect(root).toHaveAttribute("data-experience-ready", "true", { timeout: 45_000 });
  });

  test("Escape skips the intro and the page is interactive afterwards", { tag: "@hardware-webgl" }, async ({ page }) => {
    await page.goto("/tr");
    await expect(page.locator("[data-yula-loader-skip]")).toBeVisible({ timeout: 30_000 });
    await page.keyboard.press("Escape");
    const root = page.locator("[data-yula-experience]");
    await expect(root).toHaveAttribute("data-loader-visible", "false", { timeout: 45_000 });
    const overflow = await page.evaluate(() => document.documentElement.style.overflow);
    expect(overflow).not.toBe("hidden");
    await page.mouse.wheel(0, 900);
    await expect.poll(() => page.evaluate(() => window.scrollY), { timeout: 10_000 }).toBeGreaterThan(0);
  });

  test("Escape already handled elsewhere (Doors panel, menu) does not also skip the intro", { tag: "@hardware-webgl" }, async ({ page }) => {
    await page.goto("/tr");
    await expect(page.locator("[data-yula-loader-skip]")).toBeVisible({ timeout: 30_000 });
    await page.evaluate(() => {
      document.addEventListener("keydown", (e) => {
        if (e.key === "Escape") e.preventDefault();
      });
    });
    await page.keyboard.press("Escape");
    await page.waitForTimeout(400);
    const progress = await page.locator("[data-yula-loader]").getAttribute("data-loader-progress");
    expect(Number(progress)).toBeLessThan(0.5);
  });

  test("the skip button is absent where there is no opening card (reduced motion)", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/tr");
    await expect(page.locator("[data-yula-loader-skip]")).toHaveCount(0);
    await expect(page.locator("#scene-7-start [data-home-door]")).toHaveCount(4);
  });
});

test.describe("header doors and scroll lock", () => {
  test.use({ viewport: { width: 1440, height: 900 }, locale: "tr-TR" });

  test("desktop panel: four doors, href only for lab and #yollar, Esc returns focus", async ({ page }) => {
    await page.goto("/tr/projects");
    const trigger = page.locator("[data-site-doors-trigger]");
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await trigger.click();
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    const panel = page.locator("[data-site-doors-panel]");
    const hrefs = await panel.locator("a").evaluateAll((els) => els.map((e) => e.getAttribute("href")));
    expect(hrefs).toEqual(["/tr/projects", "/tr/consulting", "/tr/contact#yollar", "/tr/lab"]);
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });
});

test.describe("mobile menu scroll lock", () => {
  test.use({ viewport: { width: 390, height: 844 }, locale: "tr-TR" });

  test("open menu locks page scroll, close restores it; doors listed", async ({ page }) => {
    await page.goto("/tr/projects");
    const before = await page.evaluate(() => document.body.style.overflow);
    await page.locator("header button[aria-controls='site-mobile-navigation']").click();
    await expect(page.locator("[data-site-mobile-panel][data-open='true']")).toBeVisible();
    expect(await page.evaluate(() => document.body.style.overflow)).toBe("hidden");
    const hrefs = await page.locator("[data-site-mobile-panel] a[data-site-door]").evaluateAll((els) => els.map((e) => e.getAttribute("href")));
    expect(hrefs).toEqual(["/tr/projects", "/tr/consulting", "/tr/contact#yollar", "/tr/lab"]);
    await page.keyboard.press("Escape");
    await expect(page.locator("[data-site-mobile-panel][data-open='false']")).toBeAttached();
    expect(await page.evaluate(() => document.body.style.overflow)).toBe(before);
  });
});

test.describe("menu opened during the opening card", () => {
  test.use({ viewport: { width: 1000, height: 800 }, locale: "tr-TR" });

  test("closing the menu leaves no scroll lock behind, before or after the card leaves", { tag: "@hardware-webgl" }, async ({ page }) => {
    await page.goto("/tr");
    await expect(page.locator("[data-yula-loader-skip]")).toBeVisible({ timeout: 30_000 });
    await page.evaluate(() =>
      document.querySelector<HTMLButtonElement>("header button[aria-controls='site-mobile-navigation']")?.click(),
    );
    await expect(page.locator("[data-site-mobile-panel][data-open='true']")).toBeAttached();
    await page.evaluate(() =>
      document.querySelector<HTMLButtonElement>("[data-site-mobile-panel] button.mm-close")?.click(),
    );
    await expect(page.locator("[data-site-mobile-panel][data-open='false']")).toBeAttached();
    expect(await page.evaluate(() => document.body.style.overflow)).toBe("");
    await page.keyboard.press("Escape");
    await expect(page.locator("[data-yula-experience]")).toHaveAttribute("data-loader-visible", "false", { timeout: 45_000 });
    expect(await page.evaluate(() => document.documentElement.style.overflow)).not.toBe("hidden");
    expect(await page.evaluate(() => document.body.style.overflow)).toBe("");
  });
});

// YL-085: the door to a section of the contact page, chosen again while that page is open.
for (const width of [1440, 390]) {
  test(`the partners door works a second time on the contact page, and the next page begins at its top (${width} px)`, async ({ page }) => {
    const phone = width === 390;
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/contact");
    const choose = async (door: string) => {
      await page.locator(phone ? "header button[aria-controls='site-mobile-navigation']" : "[data-site-doors-trigger]").click();
      await page.locator(phone ? "[data-site-mobile-panel][data-open='true']" : "[data-site-doors-panel]").locator(`a[data-site-door="${door}"]`).click();
    };
    const distance = () => page.locator("#yollar").evaluate((element) => Math.abs(element.getBoundingClientRect().top));
    for (const time of ["first", "second"]) {
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
      await expect.poll(distance).toBeGreaterThan(200);
      await choose("partners");
      await expect.poll(distance, { message: `${time} choice` }).toBeLessThan(150);
      await expect(page).toHaveURL(/:\d+\/contact#yollar$/);
    }
    await choose("work");
    await expect(page).toHaveURL(/:\d+\/consulting$/);
    await expect(page.locator("main h1")).toBeInViewport();
    await expect.poll(() => page.evaluate(() => Math.round(scrollY))).toBe(0);
  });
}
