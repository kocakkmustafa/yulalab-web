import { expect, test } from "@playwright/test";
import { at, DESKTOP, LOCALES, PAGES, PHONE, prepare, settle, showWeak, THEMES, weakTexts } from "./helpers/everyone";

// YL-043: contrast in the three themes, read from the pixels that are really behind each line of text (WCAG 1.4.3).
// `weakTexts` says how. docs/operations/accessibility-3d.md says which places are not measured here and what is left to a
// person.

const EN = LOCALES[1];
const VIEWPORTS = [{ name: "phone", size: PHONE }, { name: "desktop", size: DESKTOP }] as const;

for (const theme of THEMES) {
  for (const { name, size } of VIEWPORTS) {
    // Home is measured on the desktop width. "system" ends in one of the two drawn themes: that one page shows that it does.
    const home = name === "desktop" ? [{ name: "home", path: "/" }] : [];
    for (const route of theme === "system" ? home : [...home, ...PAGES]) {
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

test("the measurement itself finds weak text and passes strong, covered and spoken-only text", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await prepare(page, "light");
  await page.goto("/en/privacy");
  await settle(page);
  await page.evaluate(() => {
    const box = document.createElement("div");
    box.style.cssText = "position:fixed;inset:200px auto auto 200px;z-index:9999;padding:20px;background:#fff;font-size:16px";
    for (const [text, color, opacity] of [["probe weak", "#8a8a8a", "1"], ["probe strong", "#595959", "1"], ["probe faded", "#595959", "0.6"], ["probe mark", "#737373", "1"]]) {
      const line = document.createElement("p");
      line.textContent = text!;
      line.style.color = color!;
      line.style.opacity = opacity!;
      // 4.7 on white, but a fine mark behind a short word takes more than 5 % of it and decides.
      if (text === "probe mark") line.style.cssText += "width:max-content;background:linear-gradient(90deg,#fff 20px,#ddd 20px,#ddd 28px,#fff 28px)";
      box.append(line);
    }
    document.body.append(box);
    // A line half under a layer that ends in a dark line (the sticky header), and text in a box of one pixel.
    const line = document.createElement("p");
    line.textContent = "probe covered";
    line.style.cssText = "position:fixed;inset:500px auto auto 200px;z-index:9999;width:200px;margin:0;background:#fff;color:#595959;font-size:16px;line-height:24px";
    const layer = document.createElement("div");
    layer.style.cssText = "position:fixed;inset:480px auto auto 200px;z-index:10000;box-sizing:border-box;width:200px;height:28px;background:#fff;border-bottom:3px solid #595959";
    const spoken = document.createElement("p");
    spoken.textContent = "probe spoken only";
    spoken.style.cssText = "position:fixed;inset:560px auto auto 200px;z-index:9999;width:1px;height:1px;margin:0;overflow:hidden;white-space:nowrap;background:#fff;color:#fff;font-size:16px";
    document.body.append(line, layer, spoken);
  });
  const { weak } = await weakTexts(page);
  const probes = weak.filter(({ text }) => text.startsWith("probe"));
  expect(probes.map(({ text }) => text)).toEqual(["probe weak", "probe faded", "probe mark"]);
  expect(probes.map(({ ground }) => ground)).toEqual(["255 255 255", "255 255 255", "221 221 221"]);
  expect(probes[0]!.place).toMatch(/^220,\d+,\d+,\d+, scrolled 0$/);
  expect(probes[0]!.ratio).toBeCloseTo(3.45, 1);
});
