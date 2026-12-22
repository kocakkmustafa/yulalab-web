import { expect, test } from "@playwright/test";
import { ACTIVE_STAGE, at, DESKTOP, LOCALES, openScene, PAGES, PHONE, prepare, SCENE_MOMENTS, settle, THEMES, weakTexts } from "./helpers/everyone";

// YL-043: contrast in the three themes, read from the pixels that are really behind each line of text (WCAG 1.4.3).
// `weakTexts` says how. docs/operations/accessibility-3d.md says what is left to a person.

const EN = LOCALES[1];
const VIEWPORTS = [{ name: "phone", size: PHONE }, { name: "desktop", size: DESKTOP }] as const;
const show = (weak: Awaited<ReturnType<typeof weakTexts>>["weak"]) =>
  weak.map(({ text, ratio, needs, size }) => `"${text}" ${ratio} < ${needs} (${size})`);

for (const theme of THEMES) {
  for (const { name, size } of VIEWPORTS) {
    // "system" ends in one of the two drawn themes: one page and one width show that it does.
    const once = theme === "system";
    if (!once || name === "desktop") test(`text over the 3D scene, every moment · ${theme} · ${name}`, async ({ page }) => {
      test.setTimeout(400_000);
      await page.emulateMedia({ colorScheme: "light" });
      await page.setViewportSize(size);
      await prepare(page, theme);
      const found: string[] = [];
      for (const moment of SCENE_MOMENTS) {
        const { stage } = moment;
        await openScene(page, EN, moment);
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme === "dark" ? "dark" : "light");
        const { inside, weak } = await weakTexts(page, ACTIVE_STAGE);
        expect(inside, `${stage}: its own text is measured`).toBeGreaterThan(0);
        found.push(...show(weak).map((line) => `${stage}: ${line}`));
      }
      expect(found, "text that is too weak over the scene").toEqual([]);
    });

    for (const route of [{ name: "home", path: "/" }, ...PAGES]) {
      if (once && route.name !== "home") continue;
      test(`${route.name} from top to bottom · ${theme} · ${name}`, async ({ page }) => {
        test.setTimeout(180_000);
        await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
        await page.setViewportSize(size);
        await prepare(page, theme);
        await page.goto(at(EN, route.path));
        await settle(page);
        const found = new Set<string>();
        let measured = 0;
        for (let screen = 0; screen < 60; screen += 1) {
          const result = await weakTexts(page);
          measured += result.measured;
          for (const line of show(result.weak)) found.add(line);
          const more = await page.evaluate(async () => {
            const before = scrollY;
            scrollBy({ top: innerHeight * 0.8, behavior: "instant" });
            await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            return scrollY > before + 1;
          });
          if (!more) break;
        }
        expect(measured).toBeGreaterThan(20);
        expect([...found], "text that is too weak").toEqual([]);
      });
    }
  }
}

test("the measurement itself finds weak text and passes strong text", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await prepare(page, "light");
  await page.goto("/en/privacy");
  await settle(page);
  await page.evaluate(() => {
    const box = document.createElement("div");
    box.style.cssText = "position:fixed;inset:200px auto auto 200px;z-index:9999;padding:20px;background:#fff;font-size:16px";
    for (const [text, color, opacity] of [["probe weak", "#8a8a8a", "1"], ["probe strong", "#595959", "1"], ["probe faded", "#595959", "0.6"]]) {
      const line = document.createElement("p");
      line.textContent = text!;
      line.style.color = color!;
      line.style.opacity = opacity!;
      box.append(line);
    }
    document.body.append(box);
  });
  const { weak } = await weakTexts(page);
  const probes = weak.filter(({ text }) => text.startsWith("probe"));
  expect(probes.map(({ text }) => text)).toEqual(["probe weak", "probe faded"]);
  expect(probes[0]!.ratio).toBeCloseTo(3.45, 1);
});
