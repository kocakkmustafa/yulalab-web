import { expect, test } from "@playwright/test";
import { ROOT_GROUPS, rootAddresses } from "../scripts/cloudflare-root-address.mjs";
import { CONTACT_PAGE, ROOT_STATIC_PAGES, rootPageProblems } from "../scripts/cloudflare-root-pages.mjs";
import { READ_HERE } from "../src/i18n/language-line";

// YL-032 slice a: the rules of the English ready-page list, on the pages a real build answers (plain
// HTTP, no script). tests/cloudflare-root-pages.test.ts covers the list and each rule on its own.

const get = { maxRedirects: 0 };
// By hand on a build with LEADS_ENABLED=1: the two deletion pages then hold their form. CI does that in deletion-form.spec.ts.
const formsOpen = process.env.LEADS_ENABLED === "1";

for (const [url, contact] of Object.entries(ROOT_STATIC_PAGES)) {
  test(`${url} is complete without script and safe as a ready file`, async ({ request }) => {
    const res = await request.get(url, get);
    expect(res.status()).toBe(200);
    expect(rootPageProblems(await res.text(), url, { contact, formsOpen })).toEqual([]);
  });

  // The server's own answer. In the Cloudflare build a file lies before it at every one of these addresses (YL-039); Netlify
  // and `next start` have none, and there the answer is the same English page as the file, whoever asks.
  test(`${url} is the same page for every visitor when the server answers`, async ({ request }) => {
    const plain = await (await request.get(url, get)).text();
    for (const headers of [{ "accept-language": "tr" }, { "accept-language": "tr", cookie: "NEXT_LOCALE=de" }] as Record<string, string>[]) {
      const res = await request.get(url, { ...get, headers });
      expect([res.status(), res.headers().location, res.headers()["set-cookie"]]).toEqual([200, undefined, undefined]);
      expect(await res.text() === plain, "the same page, to the last byte").toBe(true);
    }
    // The former English address leads here.
    const former = await request.get(`/en${url}`, get);
    expect([former.status(), new URL(former.headers().location, "https://x").pathname]).toEqual([307, url]);
  });
}

// YL-039: the same pages as files at their own address (legal and product pages, both on). Here the browser gets the file instead of the server's page.
for (const url of rootAddresses(Object.keys(ROOT_GROUPS))) {
  test(`${url} as a file: one line for a Turkish browser, none for an English one, and the page still comes alive`, async ({ browser, request, baseURL }) => {
    const built = await (await request.get(url, get)).text();
    expect(rootPageProblems(built, url, { contact: ROOT_STATIC_PAGES[url as keyof typeof ROOT_STATIC_PAGES] ?? (url === CONTACT_PAGE ? "main" : "page"), formsOpen, demo: ROOT_GROUPS.products.includes(url) })).toEqual([]);
    for (const locale of ["en-US", "tr-TR"]) {
      const context = await browser.newContext({ locale, baseURL });
      const page = await context.newPage();
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("console", (m) => { if (m.type() === "error" && /hydrat|react/i.test(m.text())) errors.push(m.text()); });
      await page.route((u) => u.pathname === url && !u.search, (route) => (route.request().resourceType() === "document"
        ? route.fulfill({ contentType: "text/html; charset=utf-8", body: built }) : route.continue()));
      await page.goto(url);
      // The language menu works only after React has taken over the page.
      await expect(page.locator("header select").first()).toBeEnabled();
      const block = page.locator("#read-here");
      if (locale === "en-US") {
        await expect(block).toBeHidden();
      } else {
        await expect(block.getByRole("link")).toHaveText([READ_HERE.tr]);
        await block.getByRole("link").click({ trial: true }); // not under anything else
        await expect(block.getByRole("link")).toHaveAttribute("href", `/tr${url}`);
      }
      await expect(page.locator("main h1").first()).toBeVisible();
      expect(errors).toEqual([]);
      await context.close();
    }
  });
}

test("the two private verification pages break the rules of a ready file", async ({ request }) => {
  for (const url of ["/data-request/verify", "/motion/consent"]) {
    const res = await request.get(url, get);
    const problems = rootPageProblems(await res.text(), url).join("\n");
    expect(problems, url).toContain("holds a per-answer nonce");
    expect(problems, url).toContain("is marked noindex");
  }
});
