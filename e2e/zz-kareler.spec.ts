import { test } from "@playwright/test";

// GEÇİCİ (commit'lenmez): WEB-008 önce/sonra ekran kareleri. KARE_DIR ve KARE_ETIKET ortamdan gelir.
const dir = process.env.KARE_DIR ?? "";
const label = process.env.KARE_ETIKET ?? "etiketsiz";
const pages = ["/en/lab", "/en/manifesto", "/en/terms"];
const viewports = [
  { name: "telefon", width: 390, height: 844 },
  { name: "masaustu", width: 1280, height: 800 },
];
const stops = [250, 700, 2600];

for (const viewport of viewports) {
  for (const route of pages) {
    test(`kare ${label} ${route} ${viewport.name}`, async ({ page }) => {
      test.skip(!dir, "KARE_DIR yok");
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.goto(route, { waitUntil: "commit" });
      const started = Date.now();
      for (const stop of stops) {
        const wait = stop - (Date.now() - started);
        if (wait > 0) await page.waitForTimeout(wait);
        await page.screenshot({
          path: `${dir}/${label}/${route.replace(/\//g, "_").slice(1)}-${viewport.name}-${stop}ms.png`,
        });
      }
    });
  }
}
