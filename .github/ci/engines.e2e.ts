import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import ar from "../../messages/ar.json";
import en from "../../messages/en.json";
import hi from "../../messages/hi.json";
import tr from "../../messages/tr.json";
import { MEASUREMENT_TEXTS } from "../../src/data/measurement-choice-texts";
import { VERIFICATION_COPY } from "../../src/data/verification-copy";
import { routing } from "../../src/i18n/routing";
import { defineLanguageEarlySuite, holdScripts } from "../../e2e/helpers/language-early-suite";
import { settled } from "../../e2e/helpers/settled";

/**
 * YL-088: what a visitor needs, in WebKit (phone and computer) and Firefox. See engines.playwright.config.ts.
 * The two form addresses are answered here; the choice about the count goes to the real server.
 */
const TEXTS = { tr, en, ar, hi };
type Lang = keyof typeof TEXTS;
const LANGS = Object.keys(TEXTS) as Lang[];
const PAGES = ["/", "/projects", "/projects/lifeos", "/notes", "/privacy", "/support", "/contact", "/delete-account/lifeos", "/data-request/verify", "/no-such-page"];
/** An address in a language: which one stands without a prefix is decided in src/i18n/routing.ts alone. */
const at = (lang: Lang, path: string) => (lang === routing.defaultLocale ? path : `/${lang}${path === "/" ? "" : path}`);
const ends = (address: string) => new RegExp(`${address}$`);
const isPhone = (page: Page) => page.viewportSize()!.width < 1280;

let faults: string[];
test.beforeEach(async ({ page }) => {
  faults = [];
  await page.route((url) => url.protocol.startsWith("http") && url.hostname !== "127.0.0.1", (route) => {
    faults.push(`asked another computer: ${route.request().url()}`);
    return route.abort();
  });
  // Without a proof of work the forms send at once.
  await page.route("**/api/challenge**", (route) => route.fulfill({ status: 503, json: { error: "challenge_unavailable" } }));
  // WebKit reports a page that was being fetched in advance when the reader left as an error of the page.
  page.on("pageerror", (error) => { if (!/[?&]_rsc=\S+ due to access control checks\.$/.test(error.message)) faults.push(error.message); });
  page.on("response", (answer) => {
    if (answer.status() >= 400 && answer.request().resourceType() !== "document" && !answer.url().includes("/api/")) faults.push(`${answer.status()} ${answer.url()}`);
  });
});

/** Goes down the page as a reader does, so that everything that enters on the way has entered. */
async function readThrough(page: Page) {
  await page.evaluate(async () => {
    for (let y = 0; y < document.documentElement.scrollHeight; y += innerHeight * 0.7) {
      scrollTo({ top: y, behavior: "instant" });
      await new Promise((resolve) => setTimeout(resolve, 60));
      // A busy computer paints later than that, and what enters does so when it is painted.
      for (let i = 0; i < 3; i += 1) await new Promise((resolve) => requestAnimationFrame(resolve));
    }
  });
}

const sideways = (page: Page) => page.evaluate(() => {
  const at = [10_000, -10_000].map((left) => {
    scrollTo({ left, behavior: "instant" });
    return Math.abs(scrollX);
  });
  scrollTo({ left: 0, behavior: "instant" });
  return Math.max(...at);
});

/** Text that ends outside the window where a page cuts it off instead of sliding. Rows that slide by themselves are left out. */
const cutOff = (page: Page) => page.evaluate(() => [...document.querySelectorAll("main :is(h1, h2, h3, p, li, a, button)")].filter((node) => {
  if (!node.textContent?.trim() || !node.getClientRects().length || node.closest("[aria-hidden=true], dialog, .sr-only")) return false;
  for (let up = node.parentElement; up; up = up.parentElement) if (/auto|scroll/.test(getComputedStyle(up).overflowX)) return false;
  const text = document.createRange();
  text.selectNodeContents(node);
  const { left, right, width } = text.getBoundingClientRect();
  return width > 1 && (left < -1 || right > innerWidth + 1);
}).map((node) => node.textContent!.trim().slice(0, 60)));

/** Headings and text that take up room and cannot be seen. The first of them is brought onto the screen: what enters on the way enters then. */
const unseen = (page: Page) => page.evaluate(() => {
  const hidden = [...document.querySelectorAll("main h1, main h2, main p")].filter((node) => {
    if (!node.textContent?.trim() || !node.getClientRects().length || node.closest("[aria-hidden=true], dialog, details:not([open]) > :not(summary)")) return false;
    let opacity = 1;
    for (let up: Element | null = node; up; up = up.parentElement) opacity *= Number(getComputedStyle(up).opacity);
    return opacity < 0.5;
  });
  hidden[0]?.scrollIntoView({ block: "center", behavior: "instant" });
  return hidden.map((node) => node.textContent!.trim().slice(0, 60));
});

/** Large titles whose lines run into each other in Arabic and Hindi. The home title of a phone (34 px) is tighter on purpose, so that the first link stays on the first screen: not judged here. */
const tightTitles = (page: Page) => page.evaluate(() => [...document.querySelectorAll("main h1")].filter((title) => {
  const { fontSize, lineHeight } = getComputedStyle(title);
  return parseFloat(fontSize) >= 38 && parseFloat(lineHeight) < parseFloat(fontSize) * 1.25;
}).map((title) => title.textContent));

for (const lang of LANGS) {
  test(`${lang}: every kind of page is whole, in its direction, without a fault`, async ({ page }) => {
    for (const path of PAGES) {
      const answer = await page.goto(at(lang, path));
      expect(answer!.status(), path).toBe(path === "/no-such-page" ? 404 : 200);
      await expect(page.locator("html"), path).toHaveAttribute("lang", lang);
      expect(await page.evaluate(() => getComputedStyle(document.documentElement).direction), path).toBe(lang === "ar" ? "rtl" : "ltr");
      await expect(page.locator("h1").first(), path).toBeVisible();
      await readThrough(page);
      await expect.poll(() => unseen(page), path).toEqual([]);
      expect(await sideways(page), path).toBe(0);
      if (lang === "ar" || lang === "hi") expect(await tightTitles(page), path).toEqual([]);
    }
    expect(faults).toEqual([]);
  });
}

test("letters twice as large: no page slides sideways", async ({ page }) => {
  // The desktop runs look at the width of a tablet too: there the footer has three columns and the least room for them.
  const widths = isPhone(page) ? [page.viewportSize()!.width] : [1440, 834];
  for (const width of widths) {
    await page.setViewportSize({ width, height: page.viewportSize()!.height });
    for (const path of ["/", "/projects/lifeos", "/contact"]) {
      await page.goto(at("tr", path));
      await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
      await expect.poll(() => sideways(page), `${path} at ${width}`).toBe(0);
      expect(await cutOff(page), `${path} at ${width}`).toEqual([]);
    }
  }
});

test("a section of a product page opens on a phone, and its text appears", async ({ page }) => {
  await page.goto(at("tr", "/projects/lifeos"));
  const heading = page.locator("#product-faq-heading");
  const part = page.locator("details:has(#product-faq-heading)");
  if (isPhone(page)) {
    await expect(part).not.toHaveAttribute("open"); // folded as soon as the page is alive
    await readThrough(page);
    await part.locator("summary").first().tap();
  }
  await expect(part).toHaveAttribute("open");
  await heading.scrollIntoViewIfNeeded();
  await expect(heading).toBeInViewport();
  await expect.poll(() => unseen(page)).toEqual([]);
  expect(faults).toEqual([]);
});

test("menu, language and theme", async ({ page }) => {
  await page.goto(at("tr", "/projects"));
  const phone = isPhone(page);
  const place = page.locator(phone ? "#site-mobile-navigation" : "header");
  const menu = page.locator("[aria-controls=site-mobile-navigation]");
  const theme = place.locator("select:has(option[value=system])");
  const language = place.locator("select:has(option[value=hi])");
  await expect(theme).toBeEnabled(); // the page is alive

  if (phone) {
    await menu.tap();
    await expect(place.getByRole("button", { name: tr.header.menuClose })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(place).not.toBeVisible();
    await expect(menu).toBeFocused();
    await menu.tap();
  }
  await theme.selectOption("light");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await language.selectOption("ar");
  await expect(page).toHaveURL(ends(at("ar", "/projects")));
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

  await expect(theme).toBeEnabled();
  if (phone) await menu.tap();
  const link = place.locator(`a[href="${at("ar", "/transparency")}"]`).first();
  await (phone ? link.tap() : link.click());
  await expect(page).toHaveURL(ends(at("ar", "/transparency")));
  await expect(page.locator("h1").first()).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.body.style.overflow)).not.toBe("hidden");
  expect(faults).toEqual([]);
});

defineLanguageEarlySuite({ name: "header", address: at("tr", "/projects"), scope: "header", still: true });

// Firefox keeps the state of fields and buttons over a reload, `disabled` too.
const WAITING = [
  ["/projects", "header select:has(option[value=system])"],
  ["/contact", "main form button[type=submit]"],
  ["/delete-account/lifeos", "[data-account-deletion-request] button[type=submit]"],
  ["/studio", "main form button[type=submit]"],
] as const;
for (const [path, control] of WAITING) {
  test(`loaded again, ${path} waits again before the scripts are there`, async ({ page }) => {
    const scripts = await holdScripts(page);
    scripts.release();
    await page.goto(at("tr", path));
    await expect(page).toHaveURL(ends(at("tr", path))); // a closed form sends its visitor to another page that has one
    const waiting = page.locator(control).first();
    await expect(waiting).toBeEnabled();
    scripts.again();
    await page.reload({ waitUntil: "commit" });
    await expect(waiting).toBeAttached();
    await expect(page.locator("footer").last()).toBeAttached(); // the page is there, Firefox has put its fields back
    await expect(waiting).toBeDisabled();
    scripts.release();
    await expect(waiting).toBeEnabled();
  });
}

test("a link to a section, and Back", async ({ page }) => {
  await page.goto(at("tr", "/projects"));
  await page.goto(at("tr", "/support"));
  const link = page.locator('main a[href^="#"]').first();
  const target = page.locator((await link.getAttribute("href"))!);
  await link.click();
  await settled(page);
  await expect(page).toHaveURL(new RegExp(`${at("tr", "/support")}#`));
  await expect(target).toBeInViewport();
  await page.goBack();
  await expect(page).toHaveURL(ends(at("tr", "/support")));
  await page.goBack();
  await expect(page).toHaveURL(ends(at("tr", "/projects")));
  await expect(page.locator("h1").first()).toBeVisible();
  expect(faults).toEqual([]);
});

test("a change of language keeps the section of the page", async ({ page }) => {
  const section = page.locator("#motion-account-deletion");
  const menu = page.locator("[aria-controls=site-mobile-navigation]");
  const place = page.locator(isPhone(page) ? "#site-mobile-navigation" : "header");
  await page.goto(`${at("tr", "/privacy/motion")}#motion-account-deletion`);
  // Far below the first screen, so being in view means that the page went there.
  expect(await section.evaluate((node) => node.getBoundingClientRect().top + window.scrollY > window.innerHeight)).toBe(true);
  for (const lang of ["en", "ar", "en"] as const) {
    const language = place.locator("select:has(option[value=hi])");
    await expect(language).toBeEnabled();
    if (isPhone(page)) await menu.tap();
    await language.selectOption(lang);
    await expect(page.locator("html")).toHaveAttribute("lang", lang);
    await expect(page).toHaveURL(ends(`${at(lang, "/privacy/motion")}#motion-account-deletion`));
    await settled(page);
    await expect(section).toBeInViewport();
  }
  expect(faults).toEqual([]);
});

test("an address with a section name opens at the section at once", async ({ page }) => {
  // The first place the page is seen at after its top. A page that glides there is cut off on the way when it is busy
  // while it loads (WebKit), so on a slow machine it stayed near its top.
  await page.addInitScript(() => {
    const look = () => {
      const box = window.scrollY > 0 && document.getElementById("motion-account-deletion")?.getBoundingClientRect();
      if (box) (window as unknown as { firstPlace: number }).firstPlace = box.top / window.innerHeight;
      else requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  await page.goto(`${at("tr", "/privacy/motion")}#motion-account-deletion`);
  const first = await page.waitForFunction(() => (window as unknown as { firstPlace?: number }).firstPlace);
  expect(await first.jsonValue(), "top of the section, in heights of the window").toBeLessThan(1);
  await settled(page);
  await expect(page.locator("#motion-account-deletion")).toBeInViewport();
  // What the style sheet says about gliding counts again for the links of the page.
  await expect.poll(() => page.evaluate(() => document.documentElement.style.scrollBehavior)).toBe("");
  expect(faults).toEqual([]);
});

test("a change of language settles, and Back and Forward too", async ({ page }) => {
  const menu = page.locator("[aria-controls=site-mobile-navigation]");
  const place = page.locator(isPhone(page) ? "#site-mobile-navigation" : "header");
  let asked: number[] = [];
  page.on("request", (request) => {
    if (!/[?&]_rsc=/.test(request.url())) return;
    asked.push(Date.now());
    // One document, one language: a page under /tr/ or /ar/ asks for nothing outside it.
    const own = /^\/(?:tr|ar)(?=\/|$)/.exec(new URL(request.headers().referer ?? page.url()).pathname)?.[0];
    if (own && !new RegExp(`^${own}(/|$)`).test(new URL(request.url()).pathname)) faults.push(`${own} asked for ${request.url()}`);
  });
  /** The page in this language, which asks for what it wants in advance and is then quiet. */
  const quiet = async (lang: Lang, path: string) => {
    await expect(page.locator("html")).toHaveAttribute("lang", lang);
    await expect(page).toHaveURL(ends(at(lang, path)));
    await settled(page);
    const start = Date.now();
    await expect.poll(() => Date.now() - Math.max(start, ...asked), { timeout: 15_000 }).toBeGreaterThan(1500);
    expect(asked.length).toBeLessThanOrEqual(60);
    asked = [];
  };
  const change = async (lang: Lang, path: string) => {
    const language = place.locator("select:has(option[value=hi])");
    await expect(language).toBeEnabled();
    if (isPhone(page)) await menu.tap();
    asked = [];
    await language.selectOption(lang);
    await quiet(lang, path);
  };
  await page.goto(at("tr", "/contact"));
  for (const path of ["/", "/privacy/motion", "/projects/lifeos"]) {
    await page.goto(at("tr", path));
    await quiet("tr", path);
    for (const lang of ["en", "ar", "en"] as const) await change(lang, path);
  }
  // Three languages later there is still one step from page to page.
  await page.goBack();
  await quiet("en", "/privacy/motion");
  await page.goBack();
  await quiet("en", "/");
  await page.goBack();
  await quiet("tr", "/contact");
  await page.goForward();
  await quiet("en", "/");
  expect(faults).toEqual([]);
});

test("contact form: an empty field, an answer that fails, then stored", async ({ page }) => {
  const copy = tr.leadForm;
  let answer: { status: number; json: object } = { status: 503, json: { error: "storage_unavailable" } };
  const bodies: Record<string, unknown>[] = [];
  await page.route("**/api/leads", (route) => {
    bodies.push(route.request().postDataJSON());
    return route.fulfill(answer);
  });
  await page.goto(at("tr", "/contact"));
  const send = page.getByRole("button", { name: copy.submit, exact: true });
  const message = page.getByLabel(copy.message, { exact: true });
  await expect(send).toBeEnabled();
  await page.getByLabel(copy.name, { exact: true }).fill("Ada Test");
  await page.getByLabel(copy.email, { exact: true }).fill("ada@example.com");
  await page.getByRole("checkbox").check();
  await send.click();
  await expect(message).toBeFocused();
  await expect(page.locator("form [data-field-error]")).toHaveText(copy.errors.message);
  expect(bodies).toEqual([]); // named on the page, nothing was sent

  await message.fill("Merhaba");
  await send.click();
  await expect(page.getByText(copy.errors.uncertain)).toBeVisible();
  await expect(message).toHaveValue("Merhaba");

  answer = { status: 201, json: { receiptId: "YL-TEST" } };
  await send.click();
  await expect(page.getByText(copy.sentBody)).toBeVisible();
  await expect(page.getByText("YL-TEST")).toBeVisible();
  expect(bodies.at(-1)).toMatchObject({ name: "Ada Test", email: "ada@example.com", message: "Merhaba", consent: true });
  expect(faults).toEqual([]);
});

test("deletion form with the keyboard", async ({ page }) => {
  const copy = tr.accountDeletion;
  const bodies: Record<string, unknown>[] = [];
  await page.route("**/api/data-request", (route) => {
    bodies.push(route.request().postDataJSON());
    return route.fulfill({ status: 202, json: { status: "submitted" } });
  });
  await page.goto(at("tr", "/delete-account/lifeos"));
  const box = page.locator("[data-account-deletion-request]");
  await expect(box.getByRole("button", { name: copy.submit, exact: true })).toBeEnabled();
  await box.getByRole("textbox", { name: copy.email, exact: true }).focus();
  await page.keyboard.type("ada@example.com");
  await page.keyboard.press("Enter");
  await expect(box.getByRole("heading", { name: copy.sentTitle, exact: true })).toBeFocused();
  expect(bodies).toEqual([expect.objectContaining({ email: "ada@example.com", requestType: "delete", product: "lifeos" })]);
  expect(faults).toEqual([]);
});

test("confirmation page: the link leaves the address, one press confirms", async ({ page }) => {
  const bodies: unknown[] = [];
  await page.route("**/api/data-request", (route) => {
    bodies.push(route.request().postDataJSON());
    return route.fulfill({ status: 200, json: { verified: true } });
  });
  // As long as the page of this tree asks for.
  const length = /\{(\d+)\}\$\/\.test\(token\)/.exec(readFileSync("src/lib/private-pages/verify.ts", "utf8"))![1];
  const token = "a".repeat(Number(length));
  await page.goto(`${at("en", "/data-request/verify")}#token=${token}`);
  await expect(page).toHaveURL(ends(at("en", "/data-request/verify")));
  expect(bodies).toEqual([]);
  await page.getByRole("button", { name: VERIFICATION_COPY.en.button, exact: true }).click();
  await expect(page.locator("#status")).toHaveText(VERIFICATION_COPY.en.verified);
  expect(bodies).toEqual([{ token }]);
  expect(faults).toEqual([]);
});

test("the choice about the count is asked, kept and can be changed", async ({ page }) => {
  const texts = MEASUREMENT_TEXTS.en;
  const kept = async () => Object.fromEntries((await page.context().cookies()).filter((c) => c.name.startsWith("yula_count_")).map((c) => [c.name, c.value]));
  await page.goto(at("en", "/projects"));
  const panel = page.locator("[data-measurement-panel]");
  await expect(panel).toBeVisible();
  expect(await kept()).toEqual({});
  await panel.getByRole("button", { name: texts.noBoth, exact: true }).click();
  await expect(panel).toHaveCount(0);
  expect(await kept()).toEqual({ yula_count_visits: "no", yula_count_speed: "no" });
  await page.reload();
  await page.locator("footer [data-measurement-choice]").click();
  await expect(panel.getByRole("heading", { name: texts.settings, exact: true })).toBeFocused();
  await panel.getByRole("button", { name: `${texts.visits}: ${texts.yes}`, exact: true }).click();
  await expect.poll(kept).toEqual({ yula_count_visits: "yes", yula_count_speed: "no" });
  await panel.getByRole("button", { name: texts.close, exact: true }).click();
  await expect(panel).toHaveCount(0);
  expect(faults).toEqual([]);
});

// The files of the page are held back until the press begins. "A slow mouse" has React take the page over between down and up;
// the other three come just before or while it does, which of the two is for the engine to say.
for (const way of ["finger", "mouse", "a slow mouse", "Enter"] as const) {
  test(`pressed while the page wakes up, a link leads on (${way})`, async ({ page }) => {
    const scripts = await holdScripts(page);
    let documents = 0;
    page.on("request", (request) => { if (request.isNavigationRequest()) documents += 1; });
    await page.goto(at("tr", "/"), { waitUntil: "commit" });
    const link = page.locator('main a[href^="/"]').first();
    const awake = () => link.evaluate((node) => Object.keys(node).some((key) => key.startsWith("__reactProps$")));
    // In the upper part of the screen: with React the question about counting comes up from the lower edge, and on a phone it
    // would lie over the link between down and up, in all three engines. Then the release belongs to the question, not to the link.
    await link.evaluate((node) => window.scrollBy({ top: node.getBoundingClientRect().top - 150, behavior: "instant" }));
    const to = (await link.getAttribute("href"))!;
    expect(to).not.toBe(at("tr", "/")); // a link to the page itself would prove nothing
    // The link stands where it stays: five times the same box. Not `document.fonts.ready`: WebKit answers that only once the
    // page has loaded, and here its scripts are held back.
    let box = await link.boundingBox();
    let still = 0;
    await expect.poll(async () => {
      const next = await link.boundingBox();
      still = next && JSON.stringify(next) === JSON.stringify(box) ? still + 1 : 0;
      box = next;
      return still;
    }, { timeout: 30_000, intervals: [100] }).toBeGreaterThanOrEqual(5);
    const { x, y, width, height } = box!;
    const spot = [x + width / 2, y + height / 2] as const;
    expect(await awake()).toBe(false);
    if (way === "Enter") await link.focus();
    else if (way !== "finger") await page.mouse.move(...spot);
    scripts.release();
    if (way === "finger") await page.touchscreen.tap(...spot);
    else if (way === "Enter") await page.keyboard.press("Enter");
    else {
      await page.mouse.down();
      if (way === "a slow mouse") await expect.poll(awake, { timeout: 30_000 }).toBe(true); // React has come between down and up
      await page.mouse.up();
    }
    await expect(page).toHaveURL(ends(to));
    await expect(page.locator("main h1").first()).toBeVisible();
    expect(documents).toBeLessThanOrEqual(2); // this page and at most one more: the press counted once
    expect(faults).toEqual([]);
  });
}
