import { expect, test } from "@playwright/test";

/** YL-090: Turkish small capitals wrote "LİFEOS", "OSTİNATO", "MOTİON". innerText is the text as it is drawn. */
test.use({ javaScriptEnabled: false });

for (const path of ["/tr/projects/lifeos", "/tr/projects/ostinato", "/tr/privacy", "/tr/privacy/lifeos", "/tr/privacy/motion", "/tr/delete-account/lifeos", "/tr/delete-account/motion"]) {
  test(`product names keep their letters on ${path}`, async ({ page }) => {
    await page.goto(path);
    const drawn = await page.locator("main").innerText();
    expect(drawn).toMatch(/LIFEOS|OSTINATO|MOTION/);
    expect(drawn.match(/LİFEOS|OSTİNATO|MOTİON|GRAVİTA|LİSSOM|CHOREİA/g) ?? []).toEqual([]);
  });
}

/** English plan names and record slugs are drawn in small capitals too: "İNDİVİDUAL", "LİFEOS-LİVE". */
const ENGLISH_BROKEN = /İNDİVİDUAL|LİFEOS|OSTİNATO|MOTİON|SİTE-|TERMS-OF-SERVİCE/g;

for (const [path, kept] of [["/tr/projects/braavolabs", "INDIVIDUAL"], ["/tr", "LIFEOS-LIVE"]] as const) {
  test(`English names keep their letters on ${path}`, async ({ page }) => {
    await page.goto(path);
    const drawn = await page.locator("main").innerText();
    expect(drawn).toContain(kept);
    expect(drawn.match(ENGLISH_BROKEN) ?? []).toEqual([]);
  });
}
