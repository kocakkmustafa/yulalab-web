import { expect, test, type Page } from "@playwright/test";

/** YL-106 (WEB-022): the scroll scene, on a build with NEXT_PUBLIC_JOURNEY_PAGES=1 and NEXT_PUBLIC_JOURNEY_SCENE=1 (project `journey-on`). */
type Device = { deviceMemory?: number; hardwareConcurrency?: number; saveData?: boolean };
const strong: Device = { deviceMemory: 8, hardwareConcurrency: 8, saveData: false };

/** What the page is told about the device, whatever machine the test runs on. */
const tell = (page: Page, device: Device) => page.addInitScript(({ deviceMemory, hardwareConcurrency, saveData }) => {
  Object.defineProperty(navigator, "deviceMemory", { value: deviceMemory, configurable: true });
  Object.defineProperty(navigator, "hardwareConcurrency", { value: hardwareConcurrency, configurable: true });
  Object.defineProperty(navigator, "connection", { value: { saveData, effectiveType: "4g", addEventListener() {}, removeEventListener() {} }, configurable: true });
}, device);
const scene = (page: Page) => page.locator("[data-journey-scene]");
/** The files of the scene that were fetched: they carry its marker. */
function sceneFiles(page: Page): Promise<boolean>[] {
  const seen: Promise<boolean>[] = [];
  page.on("response", (r) => { if (/\.js(\?|$)/.test(r.url())) seen.push(r.text().then((text) => text.includes("data-journey-scene"), () => false)); });
  return seen;
}
const fetched = async (seen: Promise<boolean>[]) => (await Promise.all(seen)).filter(Boolean).length;

test("on a strong device it comes after the page, draws, and changes with scroll", async ({ page }) => {
  await tell(page, strong);
  const files = sceneFiles(page);
  await page.goto("/en/projects");
  await expect(scene(page)).toBeAttached();
  expect(await fetched(files)).toBeGreaterThan(0); // So the zero below means something.
  const canvas = scene(page).locator("canvas");
  const drawn = () => canvas.evaluate((el: HTMLCanvasElement) => {
    const { data } = el.getContext("2d")!.getImageData(0, 0, el.width, el.height);
    let sum = 0;
    for (let i = 0; i < data.length; i += 4) sum = (sum * 31 + data[i] + data[i + 3]) % 1_000_003;
    return sum;
  });
  await expect.poll(drawn).toBeGreaterThan(0);
  const before = await drawn();
  await page.mouse.wheel(0, 700);
  await expect.poll(drawn).not.toBe(before);
});

const refused: [string, Device, "reduce" | "no-preference"][] = [
  ["less movement", strong, "reduce"],
  ["data saving", { ...strong, saveData: true }, "no-preference"],
  ["little memory", { ...strong, deviceMemory: 2 }, "no-preference"],
  ["few cores", { ...strong, hardwareConcurrency: 2 }, "no-preference"],
];
for (const [name, device, reducedMotion] of refused) {
  test(`${name}: not even fetched`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion });
    await tell(page, device);
    const files = sceneFiles(page);
    await page.goto("/en/projects");
    await page.mouse.wheel(0, 700);
    await page.waitForTimeout(3_000); // Longer than the longest wait for a quiet moment (IDLE_TIMEOUT_MS).
    await expect(scene(page)).toHaveCount(0);
    expect(await fetched(files)).toBe(0);
  });
}

/** Steps to find a product and open its page: keys pressed, height to scroll, links on the way. */
async function way(page: Page, slug: string) {
  // The question about counting has three stops of its own; it comes in late, so both ways are counted with it open.
  await expect(page.locator("[data-measurement-panel]")).toBeVisible();
  const start = await page.evaluate(() => ({ height: document.documentElement.scrollHeight, wide: document.documentElement.scrollWidth, links: document.querySelectorAll("a, button").length }));
  const top = await page.locator(`#${slug}`).evaluate((el) => Math.round(el.getBoundingClientRect().top + scrollY));
  let keys = 0;
  while (!(await page.locator(`#${slug} h3 a`).evaluate((el) => el === document.activeElement)) && keys < 80) {
    await page.keyboard.press("Tab");
    keys++;
  }
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/projects/${slug}$`));
  return { ...start, top, keys };
}

for (const slug of ["lifeos", "choreia"]) {
  test(`${slug}: finding it and opening its page takes the same steps with the scene and without`, async ({ page, context }) => {
    await tell(page, strong);
    await page.goto("/en/projects");
    await expect(scene(page)).toBeAttached();
    const withScene = await way(page, slug);
    const plain = await context.newPage();
    await tell(plain, { ...strong, saveData: true });
    await plain.goto("/en/projects");
    await plain.waitForTimeout(3_000);
    await expect(scene(plain)).toHaveCount(0);
    const without = await way(plain, slug);
    expect(withScene).toEqual(without);
    expect(withScene.keys).toBeLessThan(80);
  });
}

test("a click on a row goes through the scene to the product", async ({ page }) => {
  await tell(page, strong);
  await page.goto("/en/projects");
  await expect(scene(page)).toBeAttached();
  await page.locator("#ostinato").click({ position: { x: 5, y: 5 } });
  await expect(page).toHaveURL(/\/en\/projects\/ostinato$/);
});

for (const address of ["/en/projects", "/ar/projects"]) {
  test(`${address}: no sideways scroll at 320 px with the scene, and it is not printed`, async ({ page }) => {
    await tell(page, strong);
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto(address);
    await expect(scene(page)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await page.emulateMedia({ media: "print" });
    await expect(scene(page)).toBeHidden();
  });
}

test("it goes when the visitor asks for less movement", async ({ page }) => {
  await tell(page, strong);
  await page.goto("/en/projects");
  await expect(scene(page)).toBeAttached();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(scene(page)).toHaveCount(0);
});
