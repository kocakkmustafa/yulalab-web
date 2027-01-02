import { expect, test, type Page } from "@playwright/test";
import ar from "../messages/ar.json";
import en from "../messages/en.json";

// The page comes from one version of the site, its files from another that does not have them (src/lib/page-files.ts).
const FILES = /\/_next\/static\//;
const line = (page: Page) => page.locator("#page-files");
const alive = (page: Page) => page.waitForFunction(() => "next" in window);

/** Refuses the files of one kind, whoever asks for them, for the first `visits` times the page is opened. Counts how often it was opened. */
async function gone(page: Page, kind: "script" | "stylesheet", visits: number) {
  const opened = { times: 0 };
  page.on("request", (request) => { if (request.isNavigationRequest()) opened.times += 1; });
  const refused = new Set<string>();
  await page.route(FILES, (route) => {
    const request = route.request();
    if (request.resourceType() === kind) refused.add(request.url());
    return opened.times <= visits && refused.has(request.url())
      ? route.fulfill({ status: 404, contentType: "text/plain", body: "Not Found" })
      : route.fallback();
  });
  return opened;
}
/** Long enough for one more opening, had there been one; the second half may wait two seconds until the page is at rest. */
const quiet = async (page: Page) => { await page.waitForLoadState("load"); await page.waitForTimeout(3_000); };

for (const kind of ["script", "stylesheet"] as const) {
  test(`${kind} files gone: the page is loaded again once and is whole`, async ({ page }) => {
    const opened = await gone(page, kind, 1);
    await page.goto("/privacy");
    await expect.poll(() => opened.times).toBe(2);
    await quiet(page);
    await alive(page);
    expect(opened.times).toBe(2);
    await expect(line(page)).toHaveCount(0);
    expect(await page.evaluate(() => [...document.querySelectorAll<HTMLLinkElement>("link[rel=stylesheet]")].every((link) => link.sheet))).toBe(true);
  });
}

// Safari does not say how a file was answered, and a refused style file looks like an empty one there.
test("the browser does not say how files were answered: styles gone, loaded again once; a whole page stays", async ({ page }) => {
  await page.addInitScript(() => { delete (PerformanceResourceTiming.prototype as { responseStatus?: number }).responseStatus; });
  let asked = 0;
  page.on("request", (request) => { if (request.url().endsWith("/brand/page-files.js")) asked += 1; });
  const opened = await gone(page, "stylesheet", 1);
  await page.goto("/privacy");
  await expect.poll(() => opened.times).toBe(2);
  await expect.poll(() => asked, "the whole page asks as well").toBe(2);
  await quiet(page);
  expect(opened.times).toBe(2);
  await expect(line(page)).toHaveCount(0);
});

// Every file is refused once and alone. That takes one opening per file, and three seconds more for a file the page does not
// name, so the files are dealt out over several tests: each kind in turn, so that no test gets all the slow ones.
const PARTS = 3;
for (let part = 0; part < PARTS; part += 1) {
  test(`one single file gone: whichever it is, the page is whole at the end (part ${part + 1} of ${PARTS})`, async ({ page }) => {
    const names: string[] = [];
    page.on("request", (request) => { if (FILES.test(request.url()) && request.resourceType() === "script") names.push(new URL(request.url()).pathname); });
    const html = await (await page.goto("/privacy"))!.text();
    await quiet(page);
    const all = [...new Set(names)].sort();
    expect(all.length).toBeGreaterThan(3);
    const mine = [true, false].flatMap((named) => all.filter((name) => html.includes(name) === named).filter((_, index) => index % PARTS === part));
    for (const name of mine) {
      let refused = false;
      const only = (url: URL) => url.pathname === name;
      await page.route(only, (route) => (refused ? route.fallback() : ((refused = true), route.fulfill({ status: 404, body: "Not Found" }))));
      await page.goto("/privacy");
      // A file the page does not name comes later, for something extra: without it the page stays as it is and works.
      if (html.includes(name)) await expect.poll(() => page.evaluate(() => performance.getEntriesByType("navigation").map((entry) => (entry as PerformanceNavigationTiming).type)[0]).catch(() => "leaving"), name).toBe("reload");
      else { await quiet(page); expect(await page.evaluate(() => document.documentElement.id), name).not.toBe("__next_error__"); await expect(line(page), name).toHaveCount(0); }
      await expect(page.locator("header select:has(option[value=system])").first(), name).toBeEnabled(); // React has the page
      await page.unroute(only);
    }
  });
}

test("still gone after that: no third time, one button in the language of the page, and it loads the page again", async ({ page }) => {
  const opened = await gone(page, "script", 2);
  await page.goto("/ar/privacy");
  await expect(line(page)).toHaveText(ar.labDemos.retry);
  await quiet(page);
  expect(opened.times).toBe(2);
  await expect(page.locator("h1").first()).toBeVisible();
  const button = line(page).getByRole("button", { name: ar.labDemos.retry, exact: true });
  await expect(button).toBeInViewport({ ratio: 1 });
  await button.click();
  await alive(page);
  expect(opened.times).toBe(3);
  await expect(line(page)).toHaveCount(0);
});

for (const how of ["missing", "blocked"] as const) {
  test(`the second half of the script is ${how} too: the page stays as it came`, async ({ page }) => {
    const faults: string[] = [];
    page.on("pageerror", (error) => faults.push(String(error)));
    const opened = await gone(page, "script", 9);
    await page.route("**/brand/page-files.js", (route) => (how === "blocked" ? route.abort("blockedbyclient") : route.fulfill({ status: 404, contentType: "text/html", body: "<p>Not Found</p>" })));
    const asked = page.waitForRequest("**/brand/page-files.js");
    await page.goto("/privacy");
    await asked;
    await quiet(page);
    expect([opened.times, faults]).toEqual([1, []]);
    await expect(line(page)).toHaveCount(0);
    await expect(page.locator("h1").first()).toBeVisible();
  });
}

test("something is entered in a form: the page stays, with the text and the button", async ({ page }) => {
  let hold = () => {};
  const held = new Promise<void>((done) => { hold = done; });
  const opened = await gone(page, "script", 9);
  await page.route(FILES, async (route) => {
    if (route.request().resourceType() === "script") await held;
    await route.fallback();
  });
  await page.goto("/delete-account/lifeos", { waitUntil: "commit" });
  // Before its scripts a form of ours may take no text; the reader's own field stands for one that does.
  await page.locator("main").evaluate((main) => main.insertAdjacentHTML("afterbegin", '<textarea id="own"></textarea>'));
  await page.locator("#own").fill("half a letter");
  hold();
  await expect(line(page)).toHaveText(en.labDemos.retry);
  await quiet(page);
  expect(opened.times).toBe(1);
  await expect(page.locator("#own")).toHaveValue("half a letter");
});

test("a page with all its files: nothing is asked for twice and nothing is said", async ({ page }) => {
  const asked: string[] = [];
  page.on("request", (request) => { if ((request.resourceType() === "fetch" && FILES.test(request.url())) || request.url().endsWith("/brand/page-files.js")) asked.push(request.url()); });
  await page.goto("/privacy");
  await quiet(page);
  expect(asked).toEqual([]);
  await expect(line(page)).toHaveCount(0);
});
