import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.route("**/*", (route) => {
    const host = new URL(route.request().url()).hostname;
    return ["localhost", "127.0.0.1"].includes(host) ? route.continue() : route.abort();
  });
});

const VIEWS = [
  { name: "desktop 1440", viewport: { width: 1440, height: 900 } },
  { name: "mobile 390", viewport: { width: 390, height: 844 } },
] as const;

async function horizontalOverflow(page: Page) {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
}

/** Seconds each dot pulses. Read from the style: an animation that is over is no longer in getAnimations(). */
async function pulses(page: Page) {
  return page.locator("#scene-1-identity [data-scene1-signals]").evaluate((root) =>
    [...root.querySelectorAll("*")]
      .map((element) => getComputedStyle(element))
      .filter((style) => style.animationName === "scene1-pulse")
      .map((style) => parseFloat(style.animationDuration) * (style.animationIterationCount === "infinite" ? Infinity : Number(style.animationIterationCount))),
  );
}

for (const view of VIEWS) {
  test.describe(`scene 1 identity (${view.name})`, () => {
    test.use({ viewport: view.viewport, locale: "tr-TR" });

    test("two CTAs point at real anchors and move there", async ({ page }) => {
      await page.goto("/tr");
      const scene = page.locator("#scene-1-identity");
      const products = scene.locator('[data-scene1-cta="products"]');
      const how = scene.locator('[data-scene1-cta="how"]');
      await expect(products).toHaveAttribute("href", "#scene-3-products");
      await expect(how).toHaveAttribute("href", "#scene-4-engineering");
      await expect(products).toHaveText("Ürünleri keşfet");
      await expect(how).toHaveText("Nasıl çalıştığımızı gör");

      for (const [cta, target] of [
        [products, "#scene-3-products"],
        [how, "#scene-4-engineering"],
      ] as const) {
        await cta.scrollIntoViewIfNeeded();
        await cta.focus();
        await expect(cta).toBeFocused();
        const box = await cta.boundingBox();
        expect(box!.height).toBeGreaterThanOrEqual(44);
        await page.keyboard.press("Enter");
        await expect(page).toHaveURL(new RegExp(`${target}$`));
        // The section lands at html scroll-padding-top (globals.css): 136px under the 120px desktop header,
        // 88px under the 72px phone header. Sections add no scroll-margin of their own (it would stack).
        const landing = view.viewport.width < 768 ? 88 : 136;
        await expect
          .poll(() => page.locator(target).evaluate((el) => Math.round(el.getBoundingClientRect().top)))
          .toBeGreaterThanOrEqual(landing - 12);
        await expect
          .poll(() => page.locator(target).evaluate((el) => Math.round(el.getBoundingClientRect().top)))
          .toBeLessThanOrEqual(landing + 12);
        await page.evaluate(() => history.replaceState(null, "", location.pathname));
      }
    });

    test("three example signals are visible, labelled as examples, without overflow", async ({ page }) => {
      await page.goto("/tr");
      const signals = page.locator("#scene-1-identity [data-scene1-signal]");
      await expect(signals).toHaveCount(3);
      await signals.first().scrollIntoViewIfNeeded();
      for (let i = 0; i < 3; i++) {
        await expect(signals.nth(i)).toBeVisible();
        await expect(signals.nth(i)).toContainText("Örnek");
      }
      await expect(page.locator("#scene-1-identity [data-scene1-signals]")).toContainText(
        "gerçek ürün çıktısı ya da ölçüm değildir",
      );
      expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
    });
  });
}

test.describe("scene 1 at 320 px", () => {
  test.use({ viewport: { width: 320, height: 640 }, locale: "tr-TR" });

  test("no horizontal overflow", async ({ page }) => {
    await page.goto("/tr");
    await page.locator("#scene-1-identity").scrollIntoViewIfNeeded();
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
  });
});

test.describe("scene 1 motion", () => {
  test.use({ viewport: { width: 390, height: 844 }, locale: "tr-TR" });

  test("reduced motion: the three signals are static, no pulse", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/tr");
    await page.locator("#scene-1-identity [data-scene1-signals]").scrollIntoViewIfNeeded();
    await expect(page.locator("#scene-1-identity [data-scene1-signal]")).toHaveCount(3);
    expect(await pulses(page)).toEqual([]);
  });

  test("motion allowed: the arrow pulse exists (guards the check above) and stops within five seconds", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto("/tr");
    await page.locator("#scene-1-identity [data-scene1-signals]").scrollIntoViewIfNeeded();
    const count = await page.locator("#scene-1-identity [data-scene1-signal]").count();
    expect(count).toBe(3);
    const seconds = await pulses(page);
    expect(seconds).toHaveLength(count);
    expect(Math.max(...seconds)).toBeLessThanOrEqual(5);
  });
});

test.describe("scene 1 in /ar (RTL page, translated block)", () => {
  test.use({ viewport: { width: 390, height: 844 }, locale: "ar" });

  test("shows translated Arabic copy, both CTAs and signals, no overflow", async ({ page }) => {
    await page.goto("/ar");
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
    const scene = page.locator("#scene-1-identity");
    await scene.scrollIntoViewIfNeeded();
    await expect(page.locator('#scene-1-identity [lang="en"]')).toHaveCount(0);
    await expect(scene.locator('[data-scene1-cta="products"]')).toHaveText("استكشف المنتجات");
    await expect(scene.locator('[data-scene1-cta="how"]')).toHaveText("اطّلع على طريقة عملنا");
    await expect(scene.locator("[data-scene1-signal]")).toHaveCount(3);
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
  });
});

test.describe("scene 1 accessibility", () => {
  test.use({ viewport: { width: 390, height: 844 }, locale: "tr-TR" });

  for (const scheme of ["dark", "light"] as const) {
    test(`axe finds no serious or critical issue in scene 1 (${scheme})`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto("/tr");
      await page.locator("#scene-1-identity").scrollIntoViewIfNeeded();
      const results = await new AxeBuilder({ page })
        .include("#scene-1-identity")
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
        .analyze();
      const blocking = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
      expect(blocking.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
    });
  }
});

test.describe("scene 1 CTA focus ring", () => {
  test.use({ viewport: { width: 1440, height: 900 }, locale: "tr-TR" });

  for (const scheme of ["dark", "light"] as const) {
    test(`ring is visible, contrasts and keeps the pill radius (${scheme})`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto("/tr");
      for (const name of ["products", "how"]) {
        const cta = page.locator(`#scene-1-identity [data-scene1-cta="${name}"]`);
        await cta.scrollIntoViewIfNeeded();
        const before = await cta.evaluate((el) => getComputedStyle(el).borderRadius);
        await page.keyboard.press("Tab"); // ensure keyboard modality
        await cta.focus();
        await expect(cta).toBeFocused();
        const state = await cta.evaluate((el) => {
          const cs = getComputedStyle(el);
          return {
            width: parseFloat(cs.outlineWidth),
            style: cs.outlineStyle,
            color: cs.outlineColor,
            bg: cs.backgroundColor,
            radius: cs.borderRadius,
            page: getComputedStyle(document.querySelector("[data-home-scenes]")!).backgroundColor,
          };
        });
        expect(state.style).not.toBe("none");
        expect(state.width).toBeGreaterThan(0);
        expect(state.color).not.toBe(state.bg);
        expect(state.color).not.toBe(state.page);
        expect(state.radius).toBe(before);
        expect(parseFloat(state.radius)).toBeGreaterThan(8);
      }
    });
  }
});

test.describe("scene 1 status badges", () => {
  test.use({ viewport: { width: 1440, height: 900 }, locale: "tr-TR" });

  test("each card carries its product's real status", async ({ page }) => {
    await page.goto("/tr");
    const badges = page.locator("#scene-1-identity [data-scene1-status]");
    await expect(badges).toHaveText(["Beta", "Yayında", "Yayında"]);
  });
});
