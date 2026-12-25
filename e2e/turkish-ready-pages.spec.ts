import { expect, test } from "@playwright/test";
import { READ_HERE, TURKISH_GROUPS, turkishAddresses, withLanguageLine } from "../scripts/cloudflare-turkish-address.mjs";
import { CONTACT_PAGE, TURKISH_STATIC_PAGES, turkishPageProblems } from "../scripts/cloudflare-turkish-pages.mjs";

// YL-032 slice a: the rules of the Turkish ready-page list, on the pages a real build answers (plain
// HTTP, no script). tests/cloudflare-turkish-pages.test.ts covers the list and each rule on its own.

const get = { maxRedirects: 0 };
// By hand on a build with LEADS_ENABLED=1: the two deletion pages then hold their form. CI does that in deletion-form.spec.ts.
const formsOpen = process.env.LEADS_ENABLED === "1";

for (const [url, contact] of Object.entries(TURKISH_STATIC_PAGES)) {
  test(`${url} is complete without script and safe as a ready file`, async ({ request }) => {
    const res = await request.get(url, { ...get, headers: { "accept-language": "tr" } });
    expect(res.status()).toBe(200);
    expect(turkishPageProblems(await res.text(), url, { contact, formsOpen })).toEqual([]);
  });

  // The server's own answer. In the Cloudflare build a file lies before it at every one of these addresses (YL-039); Netlify
  // and `next start` have none, and there the language is chosen as ever.
  test(`${url} still follows the visitor's language when the server answers`, async ({ request }) => {
    const byBrowser = await request.get(url, { ...get, headers: { "accept-language": "en" } });
    expect([byBrowser.status(), new URL(byBrowser.headers().location, "https://x").pathname]).toEqual([307, `/en${url}`]);
    const byCookie = await request.get(url, { ...get, headers: { "accept-language": "tr", cookie: "NEXT_LOCALE=de" } });
    expect([byCookie.status(), new URL(byCookie.headers().location, "https://x").pathname]).toEqual([307, `/de${url}`]);
  });
}

// YL-039: the same pages as files at their own address (legal and product pages, both on). Here the browser gets the file instead of the server's page.
for (const url of turkishAddresses(Object.keys(TURKISH_GROUPS))) {
  test(`${url} as a file: one line for an English browser, none for a Turkish one, and the page still comes alive`, async ({ browser, request, baseURL }) => {
    const built = await (await request.get(url, { ...get, headers: { "accept-language": "tr" } })).text();
    expect(turkishPageProblems(built, url, { contact: TURKISH_STATIC_PAGES[url as keyof typeof TURKISH_STATIC_PAGES] ?? (url === CONTACT_PAGE ? "main" : "page"), formsOpen, demo: TURKISH_GROUPS.products.includes(url) })).toEqual([]);
    for (const locale of ["en-US", "tr-TR"]) {
      const context = await browser.newContext({ locale, baseURL });
      const page = await context.newPage();
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("console", (m) => { if (m.type() === "error" && /hydrat|react/i.test(m.text())) errors.push(m.text()); });
      await page.route((u) => u.pathname === url && !u.search, (route) => (route.request().resourceType() === "document"
        ? route.fulfill({ contentType: "text/html; charset=utf-8", body: withLanguageLine(built, url) }) : route.continue()));
      await page.goto(url);
      // The language menu works only after React has taken over the page.
      await expect(page.locator("header select").first()).toBeEnabled();
      const block = page.locator("nav[data-turkish-file]");
      if (locale === "tr-TR") {
        await expect(block).toBeHidden();
      } else {
        await expect(block.getByRole("link")).toHaveText([READ_HERE.en]);
        await block.getByRole("link").click({ trial: true }); // not under the fixed header
        await expect(block.getByRole("link")).toHaveAttribute("href", `/en${url}`);
      }
      await expect(page.locator("main h1").first()).toBeVisible();
      expect(errors).toEqual([]);
      await context.close();
    }
  });
}

test("the two private verification pages break the rules of a ready file", async ({ request }) => {
  for (const url of ["/data-request/verify", "/motion/consent"]) {
    const res = await request.get(url, { ...get, headers: { "accept-language": "tr" } });
    const problems = turkishPageProblems(await res.text(), url).join("\n");
    expect(problems, url).toContain("holds a per-answer nonce");
    expect(problems, url).toContain("is marked noindex");
  }
});
