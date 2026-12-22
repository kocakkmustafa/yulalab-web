import { expect, test } from "@playwright/test";
import { at, DESKTOP, LOCALES, PAGES, PHONE, prepare, settle, showWeak, THEMES, weakTexts } from "./helpers/everyone";

// YL-043: contrast in the three themes, read from the pixels that are really behind each line of text (WCAG 1.4.3).
// `weakTexts` says how. docs/operations/accessibility-3d.md says what is left to a person. The scene is in
// experience-everyone-scene.spec.ts.

const EN = LOCALES[1];
const VIEWPORTS = [{ name: "phone", size: PHONE }, { name: "desktop", size: DESKTOP }] as const;

for (const theme of THEMES) {
  for (const { name, size } of VIEWPORTS) {
    // "system" ends in one of the two drawn themes: one page and one width show that it does.
    const once = theme === "system";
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
          for (const line of showWeak(result.weak)) found.add(line);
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
