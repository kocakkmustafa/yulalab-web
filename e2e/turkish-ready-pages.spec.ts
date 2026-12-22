import { expect, test } from "@playwright/test";
import { TURKISH_STATIC_PAGES, turkishPageProblems } from "../scripts/cloudflare-turkish-pages.mjs";

// YL-032 slice a: the rules of the Turkish ready-page list, on the pages a real build answers (plain
// HTTP, no script). tests/cloudflare-turkish-pages.test.ts covers the list and each rule on its own.

const get = { maxRedirects: 0 };

for (const [url, contact] of Object.entries(TURKISH_STATIC_PAGES)) {
  test(`${url} is complete without script and safe as a ready file`, async ({ request }) => {
    const res = await request.get(url, { ...get, headers: { "accept-language": "tr" } });
    expect(res.status()).toBe(200);
    expect(turkishPageProblems(await res.text(), url, { contact })).toEqual([]);
  });

  // Why the list is not copied yet: a ready file would answer all of these in Turkish (slice b).
  test(`${url} still follows the visitor's language`, async ({ request }) => {
    const byBrowser = await request.get(url, { ...get, headers: { "accept-language": "en" } });
    expect([byBrowser.status(), new URL(byBrowser.headers().location, "https://x").pathname]).toEqual([307, `/en${url}`]);
    const byCookie = await request.get(url, { ...get, headers: { "accept-language": "tr", cookie: "NEXT_LOCALE=de" } });
    expect([byCookie.status(), new URL(byCookie.headers().location, "https://x").pathname]).toEqual([307, `/de${url}`]);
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
