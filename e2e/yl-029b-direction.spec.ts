import { expect, test, type APIRequestContext } from "@playwright/test";
import { SUPPORTED_LOCALES } from "../src/i18n/locales";

/**
 * YL-029b: direction on a real build. Arabic is the only right-to-left language: every page family has
 * lang="ar" dir="rtl"; the other 13 are ltr with their own lang. Latin names, addresses, versions and prices inside
 * Arabic text are isolated; arrows point with the reading direction; no sideways scroll at 320 and 390 px.
 */
test.use({ locale: "ar", extraHTTPHeaders: { "Accept-Language": "ar" } });

async function arabicPaths(request: APIRequestContext): Promise<string[]> {
  const response = await request.get("/sitemap.xml");
  expect(response.status()).toBe(200);
  const xml = await response.text();
  const out = new Set<string>();
  for (const m of xml.matchAll(/<loc>([^<]+)<\/loc>/g)) {
    const path = new URL(m[1].trim()).pathname.replace(/(.)\/+$/, "$1") || "/tr";
    if (path === "/ar" || path.startsWith("/ar/")) out.add(path);
  }
  return [...out].sort();
}
const family = (path: string) => path.split("/")[2] ?? "(home)";

test("every Arabic page has lang=ar dir=rtl", async ({ request }) => {
  const paths = await arabicPaths(request);
  expect(paths.length).toBeGreaterThan(10);
  const bad: string[] = [];
  for (const path of paths) {
    const res = await request.get(path, { maxRedirects: 0 });
    if (res.status() !== 200) continue; // redirects are covered by their own specs
    const tag = /<html\b[^>]*>/i.exec(await res.text())?.[0] ?? "";
    if (!/\blang="ar"/.test(tag) || !/\bdir="rtl"/.test(tag)) bad.push(`${path}: ${tag}`);
  }
  expect(bad).toEqual([]);
});

test("the other 13 languages are ltr with their own lang", async ({ request }) => {
  for (const locale of SUPPORTED_LOCALES.filter((l) => l !== "ar")) {
    const res = await request.get(locale === "tr" ? "/tr" : `/${locale}`, { headers: { "Accept-Language": locale } });
    expect(res.status(), locale).toBe(200);
    const tag = /<html\b[^>]*>/i.exec(await res.text())?.[0] ?? "";
    expect(tag, locale).toContain(`lang="${locale}"`);
    expect(tag, locale).toContain('dir="ltr"');
  }
});

for (const width of [320, 390]) {
  test(`${width}px: no sideways scroll on any Arabic page family`, async ({ page, request }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width, height: 800 });
    const reps = new Map<string, string>();
    for (const path of await arabicPaths(request)) if (!reps.has(family(path))) reps.set(family(path), path);
    const bad: string[] = [];
    for (const path of reps.values()) {
      const res = await page.goto(path);
      if (res?.status() !== 200) continue;
      await page.waitForLoadState("networkidle");
      const { inner, scroll } = await page.evaluate(() => ({ inner: window.innerWidth, scroll: document.documentElement.scrollWidth }));
      if (scroll > inner) bad.push(`${path}: ${scroll} > ${inner}`);
    }
    expect(bad).toEqual([]);
  });
}

// Legal and privacy texts are not edited by this item. Their literal "←" back links do not mirror yet
// (/ar/terms, /ar/accessibility, /ar/delete-account/*, /ar/privacy/*): listed in the YL-029b receipt for the text owner.
const LEGAL_FAMILIES = new Set(["privacy", "terms", "accessibility", "delete-account"]);

test("arrows and back links mirror in Arabic (outside the legal texts)", async ({ page, request }) => {
  test.setTimeout(240_000);
  const reps = new Map<string, string>();
  for (const path of await arabicPaths(request)) if (!LEGAL_FAMILIES.has(family(path)) && !reps.has(family(path))) reps.set(family(path), path);
  reps.set("product-page", "/ar/projects/lifeos"); // back link and "other products" arrows live here
  const bad: string[] = [];
  let seen = 0;
  for (const path of reps.values()) {
    const res = await page.goto(path);
    if (res?.status() !== 200) continue;
    const found = await page.evaluate(() => {
      const flipped = (el: Element) => {
        for (let n: Element | null = el; n; n = n.parentElement) {
          const s = getComputedStyle(n).scale;
          if (s.startsWith("-1") || s.startsWith("-")) return true;
          const t = getComputedStyle(n).transform;
          if (t.startsWith("matrix(-1")) return true;
        }
        return false;
      };
      const out: string[] = [];
      let count = 0;
      // glyph arrows (←, →) in text and icon arrows (lucide arrow-left / arrow-right svgs)
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const el = node.parentElement;
        if (!el || el.closest("script,style,[lang]:not([lang='ar'])")) continue;
        if (/^[\s]*[←→][\s]*$/.test(node.textContent ?? "") && !flipped(el)) out.push(`glyph "${node.textContent?.trim()}" in <${el.tagName.toLowerCase()}>`);
        if (/^[\s]*[←→][\s]*$/.test(node.textContent ?? "")) count++;
      }
      for (const svg of document.querySelectorAll("svg.lucide-arrow-left, svg.lucide-arrow-right")) {
        count++;
        if (!flipped(svg)) out.push(`icon ${svg.getAttribute("class")}`);
      }
      return { out, count };
    });
    seen += found.count;
    for (const f of found.out) bad.push(`${path}: ${f}`);
  }
  expect(seen, "the sample must contain at least one arrow").toBeGreaterThan(0);
  expect(bad).toEqual([]);
});

test("Latin addresses, versions and prices inside Arabic text are isolated", async ({ page, request }) => {
  test.setTimeout(240_000);
  const reps = new Map<string, string>();
  for (const path of await arabicPaths(request)) if (!reps.has(family(path))) reps.set(family(path), path);
  const bad: string[] = [];
  for (const path of reps.values()) {
    const res = await page.goto(path);
    if (res?.status() !== 200) continue;
    const found = await page.evaluate(() => {
      const re = /[\w.+-]+@[\w-]+\.[\w.]+|https?:\/\/\S+|\bv?\d+\.\d+\.\d+\b|\$\s?\d[\d.,]*/;
      const isolated = (el: Element) => {
        for (let n: Element | null = el; n && n !== document.body; n = n.parentElement) {
          if (n.tagName === "BDI" || n.tagName === "CODE" || n.getAttribute("dir") === "ltr") return true;
          const ub = getComputedStyle(n).unicodeBidi;
          if (ub === "isolate" || ub === "isolate-override" || ub === "plaintext") return true;
        }
        return false;
      };
      const out: string[] = [];
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const text = node.textContent ?? "";
        const el = node.parentElement;
        if (!el || el.closest("script,style,noscript,[hidden]")) continue;
        if (!/[؀-ۿ]/.test(el.textContent ?? "") && !/[؀-ۿ]/.test(el.parentElement?.textContent ?? "")) continue; // only inside Arabic text
        const m = re.exec(text);
        if (m && !isolated(el)) out.push(m[0]);
      }
      return out;
    });
    for (const f of found) bad.push(`${path}: ${f}`);
  }
  expect(bad).toEqual([]);
});
