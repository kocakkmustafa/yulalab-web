import { readFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type BrowserContextOptions, type Page } from "@playwright/test";
import { READ_HERE } from "../src/i18n/language-line";

// YL-LANG: an address without a language is English for everybody. A browser that speaks another of our languages gets one
// line with the link, and nobody is moved who did not choose. tests/language-line.test.ts runs the scripts without a page.

const port = Number(process.env.YULA_E2E_PORT ?? "4173");
const ORIGIN = `http://127.0.0.1:${port}`;
const line = (page: Page) => page.locator("#read-here");
/** The script of the line has run and decided; before that a missing line says nothing. */
const decided = (page: Page) => expect(page.locator("#read-here[data-read]")).toHaveCount(1);
const close = (page: Page) => line(page).getByRole("button");

async function visit(browser: Browser, options: BrowserContextOptions, look: (page: Page) => Promise<void>) {
  const context = await browser.newContext({ baseURL: ORIGIN, ...options });
  try {
    await look(await context.newPage());
  } finally {
    await context.close();
  }
}
const saved = async (page: Page) => (await page.context().cookies()).find((cookie) => cookie.name === "NEXT_LOCALE")?.value;
/** How long the saved choice stays, in whole days; -1 would be: until the browser is closed. */
const days = async (page: Page) => {
  const kept = (await page.context().cookies()).find((cookie) => cookie.name === "NEXT_LOCALE")!;
  return kept.expires < 0 ? -1 : Math.round((kept.expires - Date.now() / 1000) / 86_400);
};
/** Adds up every jump of the page from its first moment on. */
const watchMoves = (page: Page) => page.addInitScript(() => {
  const moved: number[] = [];
  Object.assign(window, { moved });
  new PerformanceObserver((list) => {
    for (const e of list.getEntries() as Array<PerformanceEntry & { value: number }>) moved.push(e.value);
  }).observe({ type: "layout-shift", buffered: true });
});
const moves = async (page: Page) => {
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 100)))));
  return page.evaluate(() => (window as unknown as { moved: number[] }).moved.reduce((sum, v) => sum + v, 0));
};
/** Knows the file with the texts of the line by what is in it, counts how often it is asked for and may lose it on the way. */
async function textsFile(page: Page, lost: boolean) {
  const asked: string[] = [];
  await page.route("**/_next/static/**/*.js", async (route) => {
    const answer = await route.fetch();
    if (!(await answer.text()).includes(READ_HERE.de)) return route.fulfill({ response: answer });
    asked.push(route.request().url());
    return lost ? route.abort("connectionreset") : route.fulfill({ response: answer });
  });
  return asked;
}
const choose = (page: Page, value: string) => page.context().addCookies([{ name: "NEXT_LOCALE", value, url: ORIGIN }]);

test("a German browser: English page, nobody moved, the line leads to the same place in German and that is remembered", async ({ browser }) => {
  await visit(browser, { locale: "de-DE" }, async (page) => {
    await page.goto("/privacy?a=1#contact");
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(line(page)).toBeVisible();
    await expect(line(page)).toHaveAttribute("lang", "de");
    await expect(page.getByRole("navigation", { name: READ_HERE.de, exact: true })).toHaveCount(1);
    expect(page.url()).toBe(`${ORIGIN}/privacy?a=1#contact`);
    expect(await saved(page)).toBeUndefined();

    await line(page).getByRole("link", { name: READ_HERE.de, exact: true }).click();
    await expect(page).toHaveURL(`${ORIGIN}/de/privacy?a=1#contact`);
    await expect(page.locator("html")).toHaveAttribute("lang", "de");
    await expect(line(page)).toHaveCount(0);
    expect(await saved(page)).toBe("de");
    expect(await days(page)).toBe(365);

    // Another address without a language, from a mail or a search: the same place in German, and "back" still works.
    await page.goto("/terms?b=2#x");
    await expect(page).toHaveURL(`${ORIGIN}/de/terms?b=2#x`);
    await page.goBack();
    await expect(page).toHaveURL(`${ORIGIN}/de/privacy?a=1#contact`);
  });
});

test("English has one address: whoever chose Turkish gets Turkish there, also from the former English address", async ({ browser }) => {
  await visit(browser, { locale: "tr-TR" }, async (page) => {
    await choose(page, "tr");
    await page.goto("/en/privacy?a=1#contact");
    await expect(page).toHaveURL(`${ORIGIN}/tr/privacy?a=1#contact`);
  });
  await visit(browser, { locale: "tr-TR" }, async (page) => {
    await page.goto("/en/privacy");
    await expect(line(page)).toBeVisible();
    expect(page.url()).toBe(`${ORIGIN}/privacy`);
  });
});

test("the menu takes the line and its room at the end of the page away", async ({ browser }) => {
  await visit(browser, { locale: "de-DE", viewport: { width: 1440, height: 900 } }, async (page) => {
    const room = () => page.evaluate(() => getComputedStyle(document.documentElement).paddingBottom);
    await page.goto("/terms");
    await expect(line(page)).toBeVisible();
    expect(await room()).toBe("64px");
    const menu = page.locator("header select").first();
    await expect(menu).toBeEnabled();
    await menu.selectOption("ko");
    await expect(page).toHaveURL(`${ORIGIN}/ko/terms`);
    await expect(line(page)).toHaveCount(0);
    expect(await room()).toBe("0px");
  });
});

test("a saved choice: only our own languages, never on an address that names one", async ({ browser }) => {
  await visit(browser, { locale: "de-DE" }, async (page) => {
    await choose(page, "tr");
    await page.goto("/");
    await expect(page).toHaveURL(`${ORIGIN}/tr`);
    await page.goto("/fr/terms");
    await expect(page).toHaveURL(`${ORIGIN}/fr/terms`);
    await expect(page.locator("html")).toHaveAttribute("lang", "fr");
    for (const value of ["sv", "%2F%2Fevil.example"]) {
      await choose(page, value);
      await page.goto("/terms", { waitUntil: "load" });
      await expect(page.locator("main h1")).toBeVisible();
      expect(page.url()).toBe(`${ORIGIN}/terms`);
    }
  });
});

test("the language menu: Turkish stays Turkish on the next plain address, English chosen again stays English", async ({ browser }) => {
  await visit(browser, { locale: "tr-TR", viewport: { width: 1440, height: 900 } }, async (page) => {
    const menu = () => page.locator("header select").first();
    await page.goto("/terms");
    await expect(menu()).toBeEnabled();
    await menu().selectOption("tr");
    await expect(page).toHaveURL(`${ORIGIN}/tr/terms`);
    expect(await days(page), "the menu keeps it as long as the line").toBe(365);
    await page.goto("/privacy");
    await expect(page).toHaveURL(`${ORIGIN}/tr/privacy`);
    await expect(menu()).toBeEnabled();
    await menu().selectOption("en");
    await expect(page).toHaveURL(`${ORIGIN}/privacy`);
    await expect(line(page)).toBeHidden();
    await page.goto("/terms");
    await expect(page.locator("main h1")).toBeVisible();
    expect(page.url()).toBe(`${ORIGIN}/terms`);
    await expect(line(page)).toBeHidden();
  });
});

test("by keyboard: both controls are reached and seen, closing it is remembered and leaves the reader on the page", async ({ browser }) => {
  await visit(browser, { locale: "fr-FR" }, async (page) => {
    await page.goto("/terms");
    await expect(line(page)).toBeVisible();
    const link = line(page).getByRole("link");
    let reached = false;
    for (let i = 0; i < 4 && !reached; i++) {
      await page.keyboard.press("Tab");
      reached = await link.evaluate((el) => el === document.activeElement);
    }
    expect(reached, "the link is among the first controls of the page").toBe(true);
    const outline = () => page.evaluate(() => {
      const style = getComputedStyle(document.activeElement!);
      return (style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0) || style.boxShadow !== "none";
    });
    expect(await outline()).toBe(true);
    await page.keyboard.press("Tab");
    await expect(close(page)).toBeFocused();
    expect(await outline()).toBe(true);
    await page.keyboard.press("Enter");
    await expect(line(page)).toBeHidden();
    await expect(page.locator("main")).toBeFocused();
    expect(await saved(page)).toBe("en");
    for (const path of ["/terms", "/privacy"]) {
      await page.goto(path);
      await expect(page.locator("main h1")).toBeVisible();
      await decided(page);
      await expect(line(page)).toBeHidden();
    }
  });
});

for (const locale of ["ar", "de-DE"] as const) {
  for (const colorScheme of ["dark", "light"] as const) {
    test(`320 px, ${locale}, ${colorScheme}: inside the screen, easy to tap, nothing for axe`, async ({ browser }) => {
      await visit(browser, { locale, colorScheme, viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true }, async (page) => {
        await page.goto("/terms");
        await expect(line(page)).toBeVisible();
        await expect(line(page)).toHaveAttribute("dir", locale === "ar" ? "rtl" : "ltr");
        const at = async (part: ReturnType<typeof line>) => (await part.boundingBox())!;
        const [bar, link, button] = [await at(line(page)), await at(line(page).getByRole("link")), await at(close(page))];
        expect(bar.x).toBeGreaterThanOrEqual(0);
        expect(bar.x + bar.width).toBeLessThanOrEqual(320);
        expect(bar.y + bar.height).toBeLessThanOrEqual(568.5);
        for (const box of [link, button]) {
          expect(box.height).toBeGreaterThanOrEqual(44);
          expect(box.x).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width).toBeLessThanOrEqual(320);
        }
        // Reading order: the close button comes last, on the left in Arabic.
        expect(locale === "ar" ? button.x < link.x : button.x > link.x).toBe(true);
        expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
        const found = await new AxeBuilder({ page }).include("#read-here").analyze();
        expect(found.violations.map((v) => v.id)).toEqual([]);
        // The end of the page is not under the line.
        await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" }));
        const last = await page.locator("footer[data-site-footer]").evaluate((el) => el.getBoundingClientRect().bottom);
        expect(last).toBeLessThanOrEqual((await at(line(page))).y + 1);
        await close(page).tap();
        await expect(line(page)).toBeHidden();
      });
    });
  }
}

test("nothing on the page moves when the line is there or goes", async ({ browser }) => {
  await visit(browser, { locale: "ja-JP", viewport: { width: 390, height: 844 } }, async (page) => {
    await watchMoves(page);
    await page.goto("/terms", { waitUntil: "load" });
    await expect(line(page)).toBeVisible();
    const top = () => page.locator("main h1").evaluate((el) => el.getBoundingClientRect().top);
    const before = await top();
    await close(page).click();
    await expect(line(page)).toBeHidden();
    expect(await top()).toBe(before);
    expect(await moves(page)).toBeLessThan(0.001);
  });
});

test("the texts are a file of their own: when it does not arrive there is no line, no error and no jump", async ({ browser }) => {
  for (const lost of [false, true]) {
    await visit(browser, { locale: "de-DE", viewport: { width: 390, height: 844 }, serviceWorkers: "block" }, async (page) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(String(error)));
      await watchMoves(page);
      const asked = await textsFile(page, lost);
      await page.goto("/terms", { waitUntil: "load" });
      await expect.poll(() => asked.length).toBeGreaterThan(0);
      // The first round shows that the file named here is the one the line needs.
      if (lost) await page.waitForLoadState("networkidle");
      await expect(line(page)).toBeVisible({ visible: !lost });
      expect(await moves(page)).toBeLessThan(0.001);
      await expect(line(page)).toBeVisible({ visible: !lost });
      expect(errors).toEqual([]);
      await expect(page.locator("main h1")).toBeVisible();
    });
  }
});

test("an English browser never asks for the texts of the line", async ({ browser }) => {
  await visit(browser, { locale: "en-GB", serviceWorkers: "block" }, async (page) => {
    const asked = await textsFile(page, false);
    for (const path of ["/", "/terms", "/no-such-page"]) await page.goto(path, { waitUntil: "networkidle" });
    expect(asked).toEqual([]);
  });
});

test("no line for an English browser, for a language we do not have, and on a page in another language", async ({ browser }) => {
  for (const [locale, path] of [["en-GB", "/terms"], ["nl-NL", "/terms"], ["zh-TW", "/terms"], ["de-DE", "/tr/terms"], ["tr-TR", "/fr"]] as const) {
    await visit(browser, { locale }, async (page) => {
      await page.goto(path);
      await expect(page.locator("main h1").first()).toBeVisible();
      if (locale === "nl-NL" || locale === "zh-TW") await decided(page); // the others never ask for the script
      await expect(page.locator("#read-here:visible"), `${locale} ${path}`).toHaveCount(0);
    });
  }
});

test("the home page and an unknown address have the line too", async ({ browser }) => {
  await visit(browser, { locale: "it-IT" }, async (page) => {
    for (const path of ["/", "/no-such-page"]) {
      await page.goto(path);
      await expect(line(page).getByRole("link")).toHaveText(READ_HERE.it);
      await expect(line(page).getByRole("link")).toHaveAttribute("href", path === "/" ? "/it" : `/it${path}`);
    }
  });
});

test("without script the other languages are plain links", async ({ browser }) => {
  await visit(browser, { locale: "tr-TR", javaScriptEnabled: false }, async (page) => {
    await page.goto("/privacy");
    await expect(line(page)).toBeHidden();
    await page.locator('noscript a[hreflang="tr"], nav[aria-label="Languages"] a[hreflang="tr"]').first().click();
    await expect(page).toHaveURL(`${ORIGIN}/tr/privacy`);
    await expect(page.locator("html")).toHaveAttribute("lang", "tr");
    await page.locator('noscript a[hreflang="en"], nav[aria-label="Languages"] a[hreflang="en"]').first().click();
    await expect(page).toHaveURL(`${ORIGIN}/privacy`);
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
  });
});

test("the page behind a mail link: the line keeps what stands behind #, the choice made on it opens the German page", async ({ browser }) => {
  // As long as the page wants it, whatever that is today.
  const token = "a".repeat(Number(/\[0-9a-f\]\{(\d+)\}/.exec(readFileSync("src/lib/private-pages/verify.ts", "utf8"))![1]));
  await visit(browser, { locale: "de-DE" }, async (page) => {
    const sent: string[] = [];
    page.on("request", (r) => sent.push(`${r.url()} ${r.headers().referer ?? ""}`));
    await page.goto(`/data-request/verify#token=${token}`);
    await expect(line(page)).toBeVisible();
    expect((await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id)).toEqual([]);
    await line(page).getByRole("link", { name: READ_HERE.de, exact: true }).click();
    await expect(page).toHaveURL(`${ORIGIN}/de/data-request/verify`);
    await expect(page.locator("html")).toHaveAttribute("lang", "de");
    // The one button that uses the token: it is there only when the token arrived.
    await expect(page.locator("#verify")).toBeVisible();
    expect(sent.filter((s) => s.replace(/#.*? /, " ").includes(token))).toEqual([]);
  });
});
