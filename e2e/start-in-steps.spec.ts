import { expect, test, type Page } from "@playwright/test";

// YL-085: what the page does when React starts was cut into smaller pieces, on every page: the theme told after the opening, the scan of
// the rising blocks and the header's first look after the next frame, presses on the opening's text kept from React. A visitor
// must not notice any of it. Runs on both builds; without a frame and with the pieces one by one: tests/start-without-one-long-piece.test.tsx.
const KEY = "yula.appearance.v1";
const PHONE = { width: 412, height: 839 };

const onlyHere = (page: Page) => page.route("**/*", (route) =>
  ["localhost", "127.0.0.1"].includes(new URL(route.request().url()).hostname) ? route.continue() : route.abort());
test.beforeEach(({ page }) => onlyHere(page));

const store = (page: Page, theme: string) => page.addInitScript(([key, value]) => {
  if (!sessionStorage.getItem("seeded")) { sessionStorage.setItem("seeded", "1"); localStorage.setItem(key, value); }
}, [KEY, theme]);

type Frame = { theme: string; ground: string; lists: string[] };
/** Notes every frame of every document from the moment its title is there. */
const record = (page: Page) => page.addInitScript(() => {
  const frames: Frame[] = [];
  (window as unknown as { __frames: Frame[] }).__frames = frames;
  const tick = () => {
    if (document.querySelector("main h1")) frames.push({
      theme: document.documentElement.dataset.theme ?? "none",
      ground: [document.documentElement, document.body].map((el) => getComputedStyle(el).backgroundColor).join(" "),
      lists: Array.from(document.querySelectorAll<HTMLSelectElement>(".theme-control select"), (list) => (list.disabled ? "closed" : list.value)),
    });
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
});
const recorded = (page: Page) => page.evaluate(() => (window as unknown as { __frames: Frame[] }).__frames);
const themes = (frames: Frame[]) => [...new Set(frames.map((frame) => frame.theme))];

// The theme script stands in the HTML alone, once (src/components/common/InlineScript.tsx): it has to do its work with nothing else there.
for (const route of ["/", "/tr/consulting"]) {
  for (const { stored, system, shown } of [
    { stored: "light", system: "dark", shown: "light" },
    { stored: "system", system: "light", shown: "light" },
    { stored: "system", system: "dark", shown: "dark" },
  ] as const) {
    test(`${route}, stored ${stored}, system ${system}: the first picture has the theme before any script file arrives`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: system });
      await store(page, stored);
      await page.route(/\/_next\/static\/.*\.js(\?|$)/, () => {}); // held for good
      await record(page);
      await page.goto(route, { waitUntil: "commit" });
      await expect.poll(async () => (await recorded(page)).length, { timeout: 20_000 }).toBeGreaterThan(3);
      expect(await page.evaluate(() => "next" in window)).toBe(false);
      expect(themes(await recorded(page))).toEqual([shown]);
      expect(await page.evaluate(() => document.documentElement.classList.contains("dark"))).toBe(shown === "dark");
    });
  }
}

test("after a change of language the page keeps the stored theme in every frame", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: "dark" });
  await store(page, "light");
  await record(page);
  await page.goto("/tr/manifesto");
  const list = page.locator("header").getByRole("combobox", { name: "Dil", exact: true });
  await expect(list).toBeEnabled();
  await list.selectOption("en");
  await expect(page).toHaveURL(/:\d+\/manifesto$/);
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page.locator(".theme-control select").first()).toHaveValue("light");
  await page.waitForTimeout(500);
  const frames = await recorded(page);
  expect(frames.length).toBeGreaterThan(5);
  expect(themes(frames)).toEqual(["light"]);
});

// Next sends a missing page as an empty frame and draws it in the browser: no script of the HTML runs there, React sets the theme when it starts.
test("a missing page takes the stored theme when it starts, and never shows another one", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await store(page, "light");
  await record(page);
  expect((await page.goto("/tr/yula-404-theme"))!.status()).toBe(404);
  await expect(page.locator(".theme-control select").first()).toBeEnabled();
  await page.waitForTimeout(500);
  const frames = await recorded(page);
  expect(frames.length).toBeGreaterThan(5);
  expect(themes(frames).filter((theme) => theme !== "none")).toEqual(["light"]);
  expect(frames.at(-1)!.theme).toBe("light");
});

for (const route of ["/", "/consulting"]) {
  for (const { stored, system, shown } of [
    { stored: "light", system: "dark", shown: "light" },
    { stored: "dark", system: "light", shown: "dark" },
    { stored: "system", system: "light", shown: "light" },
  ] as const) {
    test(`${route}, stored ${stored}, system ${system}: one theme in every frame, and a usable theme list always shows the stored one`, async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.emulateMedia({ colorScheme: system });
      await store(page, stored);
      await record(page);
      await page.goto(route);
      await expect(page.locator(".theme-control select").first()).toBeEnabled();
      await page.waitForTimeout(1_000);
      const frames = await recorded(page);
      expect(frames.length).toBeGreaterThan(5);
      expect([...new Set(frames.map((frame) => frame.theme))]).toEqual([shown]);
      expect([...new Set(frames.map((frame) => frame.ground))], "colours of the ground").toHaveLength(1);
      expect([...new Set(frames.flatMap((frame) => frame.lists))].filter((value) => value !== "closed")).toEqual([stored]);
    });
  }

  test(`${route}: a theme chosen in the first moment the list can be used stays`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await store(page, "light");
    await page.addInitScript(() => {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = () => {
        const list = document.querySelector<HTMLSelectElement>(".theme-control select");
        if (list && !list.disabled) {
          (window as unknown as { __before: string }).__before = list.value;
          list.value = "dark";
          list.dispatchEvent(new Event("change", { bubbles: true }));
          return;
        }
        setTimeout(() => port2.postMessage(0), 0);
      };
      port2.postMessage(0);
    });
    await page.goto(route);
    await page.waitForFunction(() => "__before" in window);
    await page.waitForTimeout(1_000);
    expect(await page.evaluate((key) => [
      (window as unknown as { __before: string }).__before, document.documentElement.dataset.theme, localStorage.getItem(key),
      document.querySelector<HTMLSelectElement>(".theme-control select")!.value,
    ], KEY)).toEqual(["light", "dark", "dark", "dark"]);
  });

  test(`${route}: with reduced motion nothing waits for a scroll`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(route);
    await expect(page.locator(".theme-control select").first()).toBeEnabled();
    await page.waitForTimeout(500);
    await expect(page.locator("[data-reveal]").first()).toBeAttached();
    await expect(page.locator("[data-reveal-state]")).toHaveCount(0);
  });

  test(`${route}: opened in a tab in the background, everything is there, and the first look makes the page live`, async ({ page }) => {
    await page.setViewportSize(PHONE);
    await store(page, "light");
    // A tab nobody looks at gets no frame. Headless Chrome has no such tab, so the frames are kept back until the first look.
    await page.addInitScript(() => {
      const native = window.requestAnimationFrame.bind(window), cancel = window.cancelAnimationFrame.bind(window);
      const waiting = new Map<number, FrameRequestCallback>();
      let id = 1_000_000;
      window.requestAnimationFrame = (callback) => { waiting.set(++id, callback); return id; };
      window.cancelAnimationFrame = (frame) => { waiting.delete(frame); cancel(frame); };
      (window as unknown as { __look: () => void }).__look = () => {
        window.requestAnimationFrame = native;
        for (const callback of waiting.values()) native(callback);
        waiting.clear();
      };
    });
    await page.goto(route);
    const list = page.locator(".theme-control select").first();
    await expect(list).toBeEnabled();
    await expect(list).toHaveValue("light");
    await page.waitForTimeout(500);
    await expect(page.locator("[data-reveal-state]")).toHaveCount(0);
    await expect(page.locator("footer[data-reveal]")).toHaveCSS("opacity", "1");
    await page.evaluate(() => (window as unknown as { __look: () => void }).__look());
    await expect(page.locator("footer[data-reveal]")).toHaveAttribute("data-reveal-state", "pending");
    await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
    await expect(page.locator("footer[data-reveal]")).toHaveAttribute("data-reveal-state", "in");
  });
}

/** Of every frame: how visible the footer is while it stands in the window. */
const watchFooter = (page: Page) => page.addInitScript(() => {
  const seen: number[] = [];
  (window as unknown as { __footer: number[] }).__footer = seen;
  const tick = () => {
    const footer = document.querySelector<HTMLElement>("footer[data-reveal]");
    const first = footer?.firstElementChild;
    if (footer && first && footer.getBoundingClientRect().top < innerHeight) {
      seen.push(Math.min(parseFloat(getComputedStyle(footer).opacity), parseFloat(getComputedStyle(first).opacity)));
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
});
const neverGoesAway = async (page: Page, lowest = 0) => {
  await expect(page.locator("footer[data-reveal]")).toHaveAttribute("data-reveal-state", "in");
  const read = () => page.evaluate(() => (window as unknown as { __footer: number[] }).__footer);
  await expect.poll(async () => (await read()).at(-1)).toBe(1);
  await page.waitForTimeout(500);
  const seen = await read();
  expect(seen.length).toBeGreaterThan(5);
  expect(Math.min(...seen)).toBeGreaterThanOrEqual(lowest);
  for (let i = 1; i < seen.length; i += 1) expect(seen[i], `frame ${i}: ${seen.slice(Math.max(0, i - 2), i + 1).join(" -> ")}`).toBeGreaterThanOrEqual(seen[i - 1] - 0.001);
};
/** The browser's own report of a scroll would make the header solid too: here only its first look can. */
const noScrollEvent = (page: Page) => page.addInitScript(() => addEventListener("scroll", (event) => event.stopImmediatePropagation(), true));
/** The scripts come once the browser stands at its place: the page's first look is then the only thing that can see it. */
const scriptsAfterTheJump = async (page: Page) => {
  let stands = () => {};
  const standing = new Promise<void>((resolve) => { stands = resolve; });
  await page.route("**/_next/static/**/*.js*", async (route) => { await standing; await route.continue(); });
  return async () => {
    // Asked while the new document takes the old one's place, there is no answer: ask again.
    await expect.poll(() => page.evaluate(() => scrollY).catch(() => 0)).toBeGreaterThan(300);
    stands();
  };
};
const solidHeader = (page: Page) => expect(page.locator("[data-site-header]")).toHaveClass(/backdrop-blur/);

test("back to the end of a page, as a new document: the header is solid without a scroll, and what the window shows does not go away", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await watchFooter(page);
  await page.goto("/consulting");
  await expect(page.locator("[data-reveal-state]").first()).toBeAttached();
  await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
  await solidHeader(page);
  await page.goto("/terms");
  await noScrollEvent(page);
  const jumped = await scriptsAfterTheJump(page);
  await page.goBack({ waitUntil: "commit" });
  await jumped();
  await solidHeader(page);
  await neverGoesAway(page);
});

test("opened at a section by its address: the header is solid without a scroll, the section stands in the window", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await noScrollEvent(page);
  const jumped = await scriptsAfterTheJump(page);
  await page.goto("/consulting#consulting-contact", { waitUntil: "commit" });
  await jumped();
  await solidHeader(page);
  await expect(page.locator("#consulting-contact")).toBeInViewport();
  await page.waitForTimeout(500);
  await expect(page.locator("#consulting-contact")).toBeInViewport();
});

test("a window that shows the whole page: the footer is never hidden", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 6_000 });
  await watchFooter(page);
  await page.goto("/consulting");
  await neverGoesAway(page, 1);
});

// Only the build with the 3D opening (playwright.config.ts).
test("3D opening: a touch on the title while the page loads reaches the scene of a phone", async ({ browser }) => {
  test.setTimeout(120_000);
  /** How often the graphics card is asked for: once by the opening, once more by the scene when it hears of a gesture. */
  const asked = async (touch: boolean) => {
    const context = await browser.newContext({ viewport: PHONE, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    await onlyHere(page);
    await page.addInitScript((pressing) => {
      const w = window as unknown as { __asked: number; __presses: number };
      w.__asked = 0;
      w.__presses = 0;
      // On every machine the same: no graphics card, so the opening is the plain page and draws nothing of its own.
      const parameter = WebGL2RenderingContext.prototype.getParameter;
      WebGL2RenderingContext.prototype.getParameter = function (name: number) {
        const value = parameter.call(this, name);
        return typeof value === "string" && /ANGLE|Google|Metal/i.test(value) ? "SwiftShader" : value;
      };
      const original = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...args: unknown[]) {
        if (args[0] === "webgl2") w.__asked += 1;
        return (original as (...all: unknown[]) => unknown).apply(this, args);
      } as typeof original;
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = () => {
        const opening = document.querySelector("[data-yula-experience]");
        if (opening?.getAttribute("data-experience-mounted") === "true" || !pressing) return;
        if (opening && Object.keys(document).some((key) => key.startsWith("_reactListening"))) {
          w.__presses += 1;
          document.querySelector("main h1")!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, pointerType: "touch" }));
        }
        setTimeout(() => port2.postMessage(0), 0);
      };
      port2.postMessage(0);
    }, touch);
    await page.goto("/");
    await expect(page.locator("[data-yula-experience]")).toHaveAttribute("data-experience-mounted", "true");
    await page.waitForTimeout(1_000);
    const result = await page.evaluate(() => { const w = window as unknown as { __asked: number; __presses: number }; return { asked: w.__asked, presses: w.__presses }; });
    await context.close();
    return result;
  };
  const without = await asked(false), after = await asked(true);
  expect(after.presses).toBeGreaterThan(0);
  expect(after.asked).toBe(without.asked + 1);
});

test("3D opening: while the card draws, the theme is there within a few frames of the takeover, on a slow phone too", async ({ browser }) => {
  test.setTimeout(120_000);
  // The scene is asked for only with the theme; the card gives up after 9 seconds and leaves the plain page.
  const context = await browser.newContext({ viewport: PHONE, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await onlyHere(page);
  await page.addInitScript(() => {
    const parameter = WebGL2RenderingContext.prototype.getParameter;
    WebGL2RenderingContext.prototype.getParameter = function (name: number) {
      const value = parameter.call(this, name);
      return typeof value === "string" && /swiftshader|llvmpipe|software/i.test(value) ? "Test GPU" : value;
    };
    const w = window as unknown as { __between: number; __card: boolean };
    w.__between = 0;
    const tick = () => {
      if (document.querySelector('[data-experience-mounted="true"]')) {
        w.__card ||= document.querySelector('[data-first-view="card"]') !== null;
        if (!document.querySelector<HTMLSelectElement>(".theme-control select")!.disabled) return;
        w.__between += 1;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await (await context.newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate: 6 });
  await page.goto("/");
  await expect(page.locator(".theme-control select").first()).toBeEnabled({ timeout: 60_000 });
  const { between, card } = await page.evaluate(() => { const w = window as unknown as { __between: number; __card: boolean }; return { between: w.__between, card: w.__card }; });
  console.log(`frames between takeover and theme: ${between}`);
  expect(card, "the card ran").toBe(true);
  expect(between).toBeLessThanOrEqual(6);
  await context.close();
});
