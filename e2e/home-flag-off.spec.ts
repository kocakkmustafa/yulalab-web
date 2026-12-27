import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

// WEB-152: W8 build flag OFF (default). Needs a build WITHOUT
// NEXT_PUBLIC_W8_EXPERIENCE=1; CI runs it in its own job (the main job builds
// with the flag on, so it excludes @flag-off).
// Markers that only exist inside src/components/experience/** bundles.
const W8_MARKERS = ["yula.linear-scroll.v1", "data-scene-host", "scene-host-canvas"];

test("@flag-off home serves the 2D showcase and requests no W8 code", async ({ page }) => {
  await page.route("**/*", (route) => {
    const host = new URL(route.request().url()).hostname;
    return ["localhost", "127.0.0.1"].includes(host) ? route.continue() : route.abort();
  });
  const scripts: string[] = [];
  page.on("response", (response) => {
    const url = response.url();
    if (/\/_next\/static\/.*\.js(\?|$)/.test(url)) scripts.push(url);
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/tr");
  await page.waitForLoadState("networkidle");
  // Scroll and gesture: a flag-on build would start probing/loading the renderer.
  await page.mouse.wheel(0, 1200);
  await page.waitForTimeout(1500);

  expect(scripts.length).toBeGreaterThan(0);
  const offenders: string[] = [];
  for (const url of scripts) {
    const body = await (await page.request.get(url)).text();
    if (W8_MARKERS.some((marker) => body.includes(marker))) offenders.push(url);
  }
  console.log(`W8 file requests: ${offenders.length} of ${scripts.length} script requests`);
  expect(offenders).toEqual([]);

  await expect(page.locator("[data-scene-host]")).toHaveCount(0);
  await expect(page.locator("canvas")).toHaveCount(0);
  await expect(page.locator("[data-home-scenes]")).toHaveCount(1);
  await expect(page.locator("section[data-home-scene] > h2")).toHaveCount(7);

  const h1 = page.locator("h1");
  await expect(h1).toHaveCount(1);
  await expect(h1).toBeVisible();
  const top = await h1.evaluate((el) => el.getBoundingClientRect().top + window.scrollY);
  expect(top).toBeGreaterThan(64); // document offset clears the fixed header
  // YL-090: the ground behind the title reaches both edges of the window; narrower, it stands there as a box.
  const ground = await h1.evaluate((el) => {
    let at: Element | null = el;
    while (at && ["rgba(0, 0, 0, 0)", "transparent"].includes(getComputedStyle(at).backgroundColor)) at = at.parentElement;
    const box = at?.getBoundingClientRect();
    return { inMain: !!at?.closest("main"), left: box?.left, right: box?.right, window: document.documentElement.clientWidth };
  });
  expect(ground).toEqual({ inMain: true, left: 0, right: ground.window, window: ground.window });

  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  console.log(`axe violations: ${results.violations.length}`);
  expect(results.violations).toEqual([]);
});

// WEB-166: the release-gate (flag-off, 2D) build answers for the doors, scene 7 links and direct-link landing. The same
// scenarios used to run only in the flag-on build (home-doors, home-scene-7, home-scenes: FLAG_ON_ONLY_TESTS).
test.describe("@flag-off 2D home: doors, scene 7 and direct links", () => {
  test.use({ viewport: { width: 1440, height: 900 }, locale: "tr-TR" });

  test.beforeEach(async ({ page }) => {
    await page.route("**/*", (route) => {
      const host = new URL(route.request().url()).hostname;
      return ["localhost", "127.0.0.1"].includes(host) ? route.continue() : route.abort();
    });
  });

  const LINKS = [
    { key: "products", href: "/tr/projects", label: "Ürünlere göz at", h1: /^Aile\.$/ },
    { key: "consulting", href: "/tr/consulting", label: "AI danışmanlığını gör", h1: /^Yapay zekâyı işinizde faydaya dönüştürün\.$/ },
    { key: "contact", href: "/tr/contact#yollar", label: "İş birliği yollarını gör", h1: null },
    { key: "lab", href: "/tr/lab", label: "Laboratuvarı gez", h1: null },
    { key: "transparency", href: "/tr/transparency", label: "Şeffaflık kayıtlarını oku", h1: /./ },
  ] as const;

  test("@flag-off scene 7 shows four doors and five real links, outside any 3D wrapper", async ({ page }) => {
    await page.goto("/tr");
    const scene = page.locator("#scene-7-start");
    await expect(scene).toHaveCount(1);
    await expect(page.locator("[data-yula-experience]")).toHaveCount(0);
    const strip = scene.locator("[data-home-doors]");
    await expect(strip).toHaveCount(1);
    await scene.scrollIntoViewIfNeeded();
    const doors = strip.locator("[data-home-door]");
    await expect(doors).toHaveCount(4);
    for (let i = 0; i < 4; i++) await expect(doors.nth(i)).toBeVisible();
    await expect(scene.getByRole("heading", { level: 3, name: "Ne için buradasın?" })).toBeVisible();
    for (const link of LINKS) {
      const anchor = scene.getByRole("link", { name: link.label, exact: true });
      await expect(anchor).toBeVisible();
      await expect(anchor).toHaveAttribute("href", link.href);
    }
    expect(await scene.locator("a[data-home-door-link]").evaluateAll((els) => els.map((e) => e.getAttribute("href")))).toEqual(
      LINKS.map((l) => l.href),
    );
  });

  test("@flag-off scene 7 live links answer 200 and a click opens each target", async ({ page }) => {
    for (const link of LINKS.filter((l) => l.h1)) {
      const res = await page.request.get(link.href);
      expect(res.status(), link.href).toBe(200);
      await page.goto("/tr");
      const anchor = page.locator(`#scene-7-start a[data-home-door-link="${link.key}"]`);
      await anchor.scrollIntoViewIfNeeded();
      await Promise.all([page.waitForURL(new RegExp(`${link.href}$`), { waitUntil: "commit", timeout: 60_000 }), anchor.click({ noWaitAfter: true })]);
      const h1 = page.getByRole("heading", { level: 1 }).first();
      await expect(h1).toBeVisible();
      await expect(h1).toHaveText(link.h1!);
    }
  });

  test("@flag-off Tab walks the five door links in reading order and Enter opens the last", async ({ page }) => {
    await page.goto("/tr");
    const links = page.locator("#scene-7-start a[data-home-door-link]");
    await links.first().scrollIntoViewIfNeeded();
    await links.first().focus();
    for (let i = 0; i < 5; i++) {
      await expect(links.nth(i)).toBeFocused();
      if (i < 4) await page.keyboard.press("Tab");
    }
    await Promise.all([page.waitForURL(/\/transparency$/, { waitUntil: "commit", timeout: 60_000 }), links.nth(4).press("Enter", { noWaitAfter: true })]);
  });

  test("@flag-off direct link /#scene-5-lab lands on its scene, in tr and en", async ({ page }) => {
    for (const home of ["/tr", "/"]) {
      await page.goto(`${home}#scene-5-lab`);
      await expect(page.locator("#scene-5-lab")).toBeVisible();
      await expect
        .poll(() => page.locator("#scene-5-lab").evaluate((el) => Math.round(el.getBoundingClientRect().top)), { timeout: 15_000 })
        .toBeLessThan(450);
    }
  });

  test("@flag-off a broken percent-escape in the hash neither throws nor blocks scrolling", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto("/tr#%E0%A4%A");
    await expect(page.locator("[data-home-scenes]")).toBeVisible();
    await expect(page.locator("html")).not.toHaveCSS("overflow", "hidden");
    await page.evaluate(() => window.scrollTo(0, 600));
    await expect.poll(() => page.evaluate(() => Math.round(window.scrollY))).toBeGreaterThan(100);
    expect(errors).toEqual([]);
  });
});
