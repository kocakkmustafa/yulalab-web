import { get } from "node:http";
import { gzipSync } from "node:zlib";
import { expect, test, type Browser, type BrowserContextOptions, type Page } from "@playwright/test";
import { expectPrimaryLink, expectTitle, FIRST_VIEW_LOCALES, PHONE_CONTEXT, PRIMARY_LINK, primaryLinkOf } from "./helpers/first-view";
import { HOME_HTML_LIMIT, homeLanguages, packedSizes } from "../scripts/quality/home-html.mjs";
import { defineFirstViewRequests, THREE_MARKERS } from "./helpers/first-view-requests";
import { defineFirstViewSuite } from "./helpers/first-view-suite";

// YL-041a slices a and b, flag-on build (project `w8-regression`, matched by the `experience*` name). Twin: first-view.spec.ts.
defineFirstViewSuite("3D on");
defineFirstViewRequests("3D on");

// YL-041d: title and main link stand on the opening card. A runner has only software WebGL, for which the site serves
// the linear document and draws no card; the renderer's name is replaced, so the card runs here as on a real phone.
const ROOT = "[data-yula-experience]";
const SCRIPT = /\/_next\/static\/.*\.js(\?|$)/;

const DESKTOP = { viewport: { width: 1280, height: 800 } };

async function onCardPhone(browser: Browser, lang: string, run: (page: Page) => Promise<void>, device: BrowserContextOptions = PHONE_CONTEXT, theme = "dark") {
  const context = await browser.newContext({ ...device, locale: lang });
  try {
    await context.addInitScript((value) => localStorage.setItem("yula.appearance.v1", value), theme);
    await context.addInitScript(() => {
      const original = WebGL2RenderingContext.prototype.getParameter;
      WebGL2RenderingContext.prototype.getParameter = function (name: number) {
        const value = original.call(this, name);
        return typeof value === "string" && /swiftshader|llvmpipe|software/i.test(value) ? "Test GPU" : value;
      };
    });
    await run(await context.newPage());
  } finally {
    await context.close();
  }
}

type Sample = { stage: string; seen: boolean; light: boolean; settled: boolean; titles: number; box: number[] };

for (const { locale, path, lang, dir } of FIRST_VIEW_LOCALES) {
  // Every language on a dark phone; one also in the light theme (the card stays black); left and right on a desktop.
  const runs = [
    { name: "phone", device: PHONE_CONTEXT as BrowserContextOptions, theme: "dark" },
    ...(locale === "en" ? [{ name: "phone, light theme", device: PHONE_CONTEXT as BrowserContextOptions, theme: "light" }] : []),
    ...(locale === "en" || locale === "ar" ? [{ name: "desktop 1280", device: DESKTOP as BrowserContextOptions, theme: "dark" }] : []),
  ];
  test.describe(`opening card, ${locale}`, () => {
    for (const { name, device, theme } of runs) test(`${name}: title and main link are visible in every frame, before and while the card runs, and do not move`, async ({ browser }) => {
      test.setTimeout(120_000);
      await onCardPhone(browser, lang, async (page) => {
        // Long enough for painted frames of the server HTML with its fonts, before any script.
        await page.route(SCRIPT, (route) => { setTimeout(() => void route.continue().catch(() => {}), 2_000); });
        await page.addInitScript((selector) => {
          const samples: Sample[] = [];
          (window as unknown as { __card: Sample[] }).__card = samples;
          const sample = () => {
            const root = document.querySelector<HTMLElement>("[data-yula-experience]");
            const parts = [document.querySelector("main h1"), document.querySelector(selector)];
            if (root && document.readyState !== "loading" && document.querySelector("[data-yula-loader]")) {
              const seen = parts.every((el) => {
                if (!el?.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
                const box = el.getBoundingClientRect();
                const top = document.elementFromPoint(box.left + box.width / 2, box.top + 12);
                return Boolean(top && el.contains(top));
              });
              samples.push({
                stage: root.dataset.firstView ?? "none", seen,
                light: parts.every((el) => el && getComputedStyle(el).color.match(/\d+/g)!.slice(0, 3).every((c) => Number(c) > 150)),
                settled: document.fonts.status === "loaded",
                titles: document.querySelectorAll("main h1").length,
                box: parts.flatMap((el) => { const r = el?.getBoundingClientRect(); return r ? [r.x, r.y, r.width, r.height] : []; }),
              });
            }
            requestAnimationFrame(sample);
          };
          requestAnimationFrame(sample);
        }, PRIMARY_LINK);
        await page.goto(path, { waitUntil: "domcontentloaded" });
        const root = page.locator(ROOT);
        await expect(root).toHaveAttribute("data-first-view", "card", { timeout: 45_000 });
        await expect(root).toHaveAttribute("data-loader-visible", "false", { timeout: 60_000 });
        const samples = await page.evaluate(() => (window as unknown as { __card: Sample[] }).__card);
        for (const stage of ["server", "card"]) expect(samples.filter((s) => s.stage === stage).length, `frames: ${stage}`).toBeGreaterThan(3);
        expect(samples.filter((s) => !s.seen || s.titles !== 1), "frames without title or link, or with two titles").toEqual([]);
        expect(samples.filter((s) => (s.stage === "server" || s.stage === "card") && !s.light), "frames with dark text on the black card").toEqual([]);
        const settled = samples.filter((s) => s.settled && (s.stage === "server" || s.stage === "card"));
        expect(new Set(settled.map((s) => s.stage)).size, "both stages measured with their fonts").toBe(2);
        for (const s of settled) s.box.forEach((v, i) => expect(Math.abs(v - settled[0]!.box[i]!), `${s.stage}, value ${i}`).toBeLessThanOrEqual(1));
        // The scene arrived (not the fallback): the title is still where it was.
        if ((await root.getAttribute("data-experience-fallback")) !== "true") {
          const box = (await page.locator("main h1").boundingBox())!;
          expect(Math.abs(box.y - settled[0]!.box[1]!)).toBeLessThanOrEqual(1);
        }
      }, device, theme);
    });

    test("the 3D file held back: title and main link are visible and usable while the card waits", async ({ browser }) => {
      test.setTimeout(120_000);
      await onCardPhone(browser, lang, async (page) => {
        let held = 0;
        await page.route(SCRIPT, async (route) => {
          try {
            const response = await route.fetch();
            const body = await response.text();
            if (THREE_MARKERS.some((marker) => body.includes(marker))) { held += 1; return; }
            await route.fulfill({ response, body });
          } catch { /* the page closed first */ }
        });
        await page.goto(path, { waitUntil: "domcontentloaded" });
        await expect.poll(() => held, { timeout: 45_000 }).toBeGreaterThan(0);
        await expect(page.locator(ROOT)).toHaveAttribute("data-first-view", "card");
        await expectTitle(page, lang, dir);
        await expectPrimaryLink(page);
        await expect(page.locator("[data-yula-loader]"), "the card is still there").toHaveCount(1);
        // Followed on the card: the address is kept, and without the 3D file the linear document opens at the section.
        await primaryLinkOf(page).click();
        expect(await page.evaluate(() => location.hash)).toBe("#experience-portfolio");
        await expect(page.locator(ROOT)).toHaveAttribute("data-loader-visible", "false", { timeout: 60_000 });
        await expect.poll(() => page.locator("#experience-portfolio").evaluate((el) => Math.abs(el.getBoundingClientRect().top)), { timeout: 15_000 }).toBeLessThan(120);
      });
    });
  });
}

test("opening card, scripts never arrive: the main link opens the linear document at the section", async ({ browser }) => {
  await onCardPhone(browser, "en-US", async (page) => {
    await page.route(SCRIPT, (route) => route.abort());
    await page.goto("/en", { waitUntil: "domcontentloaded" });
    await expectPrimaryLink(page);
    await primaryLinkOf(page).click();
    await expect(page.locator("[data-yula-loader]")).toBeHidden();
    await expect(page.locator("#experience-portfolio")).toBeInViewport();
  });
});

// YL-041: WebGL is withheld in the page, so this also holds on a machine with a graphics card.
test.describe("no 3D on this device", () => {
  for (const { locale, path, lang, dir } of FIRST_VIEW_LOCALES) {
    test(`${locale}: the full page with its large title is painted before any script file arrives, and stays where it is`, async ({ browser }) => {
      test.setTimeout(90_000);
      const context = await browser.newContext({ ...PHONE_CONTEXT, locale: lang });
      try {
        const page = await context.newPage();
        const held: (() => void)[] = [];
        let open = false;
        await page.route(SCRIPT, async (route) => {
          if (!open) await new Promise<void>((release) => held.push(release));
          await route.continue().catch(() => {});
        });
        await page.addInitScript(() => {
          const original = HTMLCanvasElement.prototype.getContext;
          HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string, ...rest: unknown[]) {
            return kind.startsWith("webgl") ? null : (original as (...args: unknown[]) => unknown).call(this, kind, ...rest);
          } as typeof original;
          const paints: string[] = [];
          (window as unknown as { __largest: string[] }).__largest = paints;
          new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) paints.push((entry as PerformanceEntry & { element?: Element }).element?.tagName ?? "?");
          }).observe({ type: "largest-contentful-paint", buffered: true });
        });
        await page.goto(path, { waitUntil: "commit" });
        const root = page.locator(ROOT);
        await expect(root).toHaveAttribute("data-first-view", "none", { timeout: 30_000 });
        await expect(root, "React has not run").toHaveAttribute("data-experience-mounted", "false");
        await expect(page.locator("[data-yula-loader]")).toBeHidden();
        const title = page.locator("main h1");
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
        const before = (await title.boundingBox())!;
        await expect.poll(() => page.evaluate(() => (window as unknown as { __largest: string[] }).__largest.length)).toBeGreaterThan(0);
        // Two frames, so the paint of the full page is in the list.
        await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
        await page.waitForTimeout(300);
        await expectTitle(page, lang, dir);
        const tags = await page.evaluate(() => (window as unknown as { __largest: string[] }).__largest);
        expect(tags.at(-1), "the largest paint is the title").toBe("H1");
        const paints = tags.length;
        open = true;
        held.forEach((release) => release());
        await expect(root).toHaveAttribute("data-experience-mounted", "true", { timeout: 45_000 });
        await expect(root).toHaveAttribute("data-experience-fallback", "true");
        await page.waitForTimeout(500);
        expect(await page.evaluate(() => (window as unknown as { __largest: string[] }).__largest.length), "no larger paint after the scripts").toBe(paints);
        const after = (await title.boundingBox())!;
        for (const side of ["x", "y", "width", "height"] as const) expect(Math.abs(after[side] - before[side]), side).toBeLessThanOrEqual(1);
      } finally {
        await context.close();
      }
    });
  }

  test("somebody already reading stays at their place when the scripts arrive", async ({ browser }) => {
    test.setTimeout(90_000);
    const context = await browser.newContext({ ...PHONE_CONTEXT, locale: "en-US" });
    try {
      const page = await context.newPage();
      const held: (() => void)[] = [];
      let open = false;
      await page.route(SCRIPT, async (route) => {
        if (!open) await new Promise<void>((release) => held.push(release));
        await route.continue().catch(() => {});
      });
      await page.addInitScript(() => { HTMLCanvasElement.prototype.getContext = (() => null) as never; });
      await page.goto("/en", { waitUntil: "commit" });
      const root = page.locator(ROOT);
      await expect(root).toHaveAttribute("data-first-view", "none", { timeout: 30_000 });
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollHeight)).toBeGreaterThan(3_000);
      await page.evaluate(() => {
        window.scrollTo({ top: 900, behavior: "instant" });
        const seen = [window.scrollY];
        (window as unknown as { __places: number[] }).__places = seen;
        window.addEventListener("scroll", () => seen.push(window.scrollY));
      });
      open = true;
      held.forEach((release) => release());
      await expect(root).toHaveAttribute("data-experience-mounted", "true", { timeout: 45_000 });
      await page.waitForTimeout(1_500);
      const places = await page.evaluate(() => (window as unknown as { __places: number[] }).__places);
      expect(Math.min(...places), "never moved towards the top").toBeGreaterThan(800);
    } finally {
      await context.close();
    }
  });
});

// YL-041: the roadmap's 40 KB for the first HTML, with the opening on; scripts/quality/js-budget.mjs holds it for the build with it off.
test("HTML of the home page with the 3D opening: under 40 KB as the visitor gets it, in every language", async ({ request }) => {
  const languages = homeLanguages();
  expect(languages.length).toBeGreaterThanOrEqual(14);
  for (const language of languages) {
    // No redirect is followed: the site may remember the language before and lead "/" there.
    const answer = await request.get(language === "tr" ? "/" : `/${language}`, { maxRedirects: 0, headers: { "Accept-Language": language } });
    expect(answer.status(), language).toBe(200);
    const html = await answer.body();
    expect(html.toString("utf8"), language).toContain(`<html lang="${language}"`);
    const { zstd, brotli, gzip } = packedSizes(html);
    console.log(`home HTML ${language}: zstd ${zstd}, brotli ${brotli} / ${HOME_HTML_LIMIT} B (gzip ${gzip}, only reported)`);
    expect.soft(Math.max(zstd, brotli), language).toBeLessThanOrEqual(HOME_HTML_LIMIT);
  }
});

// The same page as the speed run counts it (docs/operations/speed-comparison.md): what this server sends, Gzip with its
// headers, in KB of 1024 bytes, for the addresses of that run. Only ever lowered.
const SENT_LIMIT = 40 * 1024;
test("HTML of the home page with the 3D opening: under 40 KB as this server sends it, headers included", async ({ baseURL }) => {
  for (const [path, language] of [["/", "tr"], ["/en", "en"]]) {
    const sent = await new Promise<{ status?: number; encoding?: string; bytes: number }>((done, failed) => {
      get(new URL(path, baseURL), { headers: { "Accept-Encoding": "gzip", "Accept-Language": language } }, (answer) => {
        let bytes = answer.rawHeaders.reduce((sum, part) => sum + part.length + 2, 0); // ": " or the line end
        answer.on("data", (part: Buffer) => { bytes += part.length; });
        answer.on("end", () => done({ status: answer.statusCode, encoding: answer.headers["content-encoding"], bytes }));
        answer.on("error", failed);
      }).on("error", failed);
    });
    console.log(`home HTML ${language} as sent: ${sent.bytes} / ${SENT_LIMIT} B`);
    expect(sent, language).toMatchObject({ status: 200, encoding: "gzip" });
    expect.soft(sent.bytes, language).toBeLessThanOrEqual(SENT_LIMIT);
  }
});

// YL-041: scripts named in the HTML of the home page, counted like scripts/quality/js-budget.mjs does for the build with
// the opening off. Finished build 9bfd37c4: 214209 B, before the message parser (9 KB) and framer-motion left the pages.
// Only ever lowered; the 3D file itself is asked for later. YL-098: 4000 less, Lenis (5.4 KB packed) comes with the journey.
const FIRST_LOAD_LIMIT = 200_000;
test("first load of the home page with the 3D opening: scripts stay under their limit", async ({ request }) => {
  const html = await (await request.get("/en")).text();
  const files = new Set([...html.matchAll(/<script\b[^>]*>/g)].map((m) => m[0])
    .filter((tag) => !/nomodule/i.test(tag))
    .flatMap((tag) => /\ssrc="(\/_next\/static\/[^"]+\.js[^"]*)"/.exec(tag)?.[1] ?? []));
  expect(files.size).toBeGreaterThan(3);
  let bytes = 0;
  for (const file of files) {
    const response = await request.get(file.replaceAll("&amp;", "&"));
    expect(response.status(), file).toBe(200);
    bytes += gzipSync(await response.body(), { level: 9 }).length;
  }
  console.log(`first-load scripts with the 3D opening: ${bytes} / ${FIRST_LOAD_LIMIT} B in ${files.size} files`);
  expect(bytes).toBeLessThanOrEqual(FIRST_LOAD_LIMIT);
});
