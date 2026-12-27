#!/usr/bin/env node
/**
 * YL-041: how long the page takes to answer a tap or a key, measured on a built state without a phone.
 * Used by .github/workflows/speed-compare.yml; docs/operations/speed-comparison.md.
 *
 *   node <new>/scripts/speed-taps.mjs --out <dir>     run inside a built state; writes <dir>/raw/<page>.json
 *   node <new>/scripts/speed-taps.mjs --recording --out <dir>     no number that counts: one visit of the first page of the set
 *                                                   (home, projects or product) with the browser's own recording, <dir>/<set>.trace.json,
 *                                                   and what it read, <set>.json
 *
 * Real touches and keys through the browser's own protocol (not events made by a script), a phone-sized page, the
 * processor slowed down four times as lighthouse.mjs does it. The number is the browser's Event Timing: from the touch
 * to the next frame on the screen, the same figure INP is made of. A visit counts as its slowest interaction.
 * It is a laboratory value: no visitor, no real phone, and only the actions in SCENARIOS. No form is sent.
 *
 * Beside the number stands what it is made of (`parts`): waiting until the page takes the event, its own work, drawing until
 * the next frame, and the long frames of that time with their scripts. The number itself does not depend on it.
 *
 * SPEED_SET=projects (YL-104) visits the product list in three languages instead; default is `site`.
 * SPEED_SET=products-1 to products-4 (YL-085): the product pages and the contact page, four pages each, so that every part ends in time.
 *
 * A visit that breaks off is written with `inp: null` and the reason; speed-compare.mjs then calls the run incomplete.
 */
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Event Timing reports nothing shorter. An action without a report was at most this long. */
const SHORTEST_MS = 16;
const SLOWDOWN = 4;
const PORT = 4193;

// The home page with the 3D opening on has a menu of its own (<details>); every other page has the drawer.
const MENU = "header button[aria-controls='site-mobile-navigation']:visible, [data-yula-experience] header summary:visible";
const DRAWER = "#site-mobile-navigation";
const NAME = "main form input[name='name']";

const openMenu = {
  name: "open the menu",
  run: async (page) => {
    const menu = page.locator(MENU).first();
    await menu.tap();
    await page.waitForFunction(() => document.querySelector("#site-mobile-navigation[open], [data-yula-experience] header details[open]"));
  },
};
const closeMenu = {
  name: "close the menu",
  run: async (page) => {
    const drawer = page.locator(`${DRAWER}[open]`);
    if (await drawer.count()) await drawer.locator("button.mm-close").tap();
    else await page.locator(MENU).first().tap();
    await page.waitForFunction(() => !document.querySelector("#site-mobile-navigation[open], [data-yula-experience] header details[open]"));
  },
};
const changeLanguage = {
  name: "change the language",
  run: async (page) => {
    const before = await page.evaluate(() => document.documentElement.lang);
    const list = page.locator(`${DRAWER} select:has(option[value='de'])`);
    await list.focus();
    // The list of a phone is drawn by its system, outside the page; a key changes the value inside the page.
    await page.keyboard.press("ArrowDown");
    // Since YL-043 an arrow only looks through the languages: the list shows another one than the page has, and Enter opens
    // it. An older state changes the page at the arrow and gets no second key.
    if (await list.evaluate((el) => el.value !== document.documentElement.lang)) {
      // Enter can load a whole new document, and a report not handed out by then is lost: the answer to the arrow comes first.
      await page.waitForTimeout(300);
      await page.keyboard.press("Enter");
    }
    await page.waitForFunction((lang) => document.documentElement.lang !== lang, before);
  },
};

/**
 * YL-085: a press on a control while the page loads. React answers a control at once, unlike the title, so it can be slow when
 * the title is not. As soon as React listens and the control is the topmost thing at its place. The first selector that is in the
 * page decides, so the press never falls on something that only stands earlier in the document.
 * @param {string} name
 * @param {string[]} selectors
 * @returns {{ name: string, early: boolean, run: (page: any) => Promise<void> }}
 */
const pressEarly = (name, selectors) => ({
  name,
  early: true,
  run: async (page) => {
    const at = await page.waitForFunction((wanted) => {
      // When React had the opening. A finger set down before that and heard after it waited behind the takeover, and that wait counts.
      const opening = document.querySelector("[data-yula-experience]");
      const has = () => opening?.getAttribute("data-experience-mounted") === "true";
      if (opening && !window.__speedTakeover) {
        const takeover = window.__speedTakeover = { at: has() ? 0 : Infinity };
        new MutationObserver(() => { if (has()) takeover.at = Math.min(takeover.at, performance.now()); }).observe(opening, { attributeFilter: ["data-experience-mounted"] });
      }
      if (!Object.keys(document).some((key) => key.startsWith("_reactListening"))) return undefined;
      for (const el of document.querySelectorAll(wanted.find((selector) => document.querySelector(selector)) ?? "none")) {
        // Without the opening the first link of the text stands below the window; a visitor scrolls to it.
        if (!opening && el.getBoundingClientRect().top >= innerHeight) el.scrollIntoView({ block: "center", behavior: "instant" });
        const box = el.getBoundingClientRect(), x = box.x + box.width / 2, y = box.y + box.height / 2;
        if (!(box.width > 0 && el.contains(document.elementFromPoint(x, y)))) continue;
        // With 3D the opening card lies over the menu until React has long had the opening: no visitor can press it while the page loads.
        const covered = has();
        // What the press met, noted by the press itself: between this look and the touch the page goes on.
        window.addEventListener("pointerdown", (event) => {
          // Not judged either: when the page was through with the click, seen from the finger. A click that is held until after
          // the frame leaves the number of the row and is found here.
          window.addEventListener("click", () => { window.__speedPress.clicked = Math.round(performance.now() - event.timeStamp); }, { once: true });
          window.__speedPress = {
            on: `${el.tagName} ${el.getAttribute("href") ?? el.getAttribute("aria-label") ?? el.textContent.trim()}`, hit: el.contains(event.target),
            // Not a judgement, for reading: React may have the control a frame before the opening says so.
            had: Object.keys(el).some((key) => key.startsWith("__reactProps$")),
            covered,
            taken: (window.__speedTakeover?.at ?? Infinity) <= event.timeStamp,
          };
        }, { capture: true, once: true });
        return { x, y };
      }
      return undefined;
    }, selectors, { polling: 10 });
    const { x, y } = await at.jsonValue();
    await page.touchscreen.tap(x, y);
    return judgePress(await page.evaluate(() => window.__speedPress));
  },
});

/**
 * Only a press on its control, begun while the opening still waits for React, measures what the row says. Any other makes the
 * visit void; one that only had to wait until React was done is no other, it is the slow case.
 * @param {{ on: string, hit: boolean, had?: boolean, covered?: boolean, taken: boolean } | undefined} press
 */
export function judgePress(press) {
  if (!press) throw new Error("the press never arrived");
  if (!press.hit) throw new Error(`the press missed its control (${press.on})`);
  // Another visit would meet the same.
  if (press.covered) throw new Error(`the control could not be pressed before React had the opening (${press.on})`);
  if (press.taken) throw Object.assign(new Error(`React had the opening before the press (${press.on})`), { early: false });
  return press;
}

export const SCENARIOS = [
  {
    asked: "/",
    steps: [
      {
        name: "tap during loading",
        // As soon as anything is on the screen, wherever the page is with its scripts; the title is no link.
        early: true,
        run: async (page) => {
          const box = await page.locator("main h1").first().boundingBox();
          // The older state hides the title behind the opening card at this moment; then the card is touched.
          await page.touchscreen.tap(box ? box.x + 10 : 20, box ? box.y + 10 : 400);
        },
      },
      openMenu, closeMenu,
    ],
  },
  { asked: "/lab", steps: [openMenu, closeMenu] },
  {
    asked: "/contact",
    steps: [
      { name: "tap the name field", run: async (page) => { await page.locator(NAME).tap(); await page.waitForFunction((s) => document.activeElement === document.querySelector(s), NAME); } },
      { name: "type in the name field", run: async (page) => { await page.keyboard.type("Ada", { delay: 120 }); await page.waitForFunction((s) => document.querySelector(s).value === "Ada", NAME); } },
    ],
  },
  { asked: "/projects", steps: [openMenu, changeLanguage] },
  // Each a visit of its own: the first press of a visit takes the wait away from the second. The link is the first one of the
  // opening's text, without the opening the first one of the page that leads to another page. `stay`: the browser does not load
  // the next document, which could take the answer with it; React and its router still do all they do for such a press.
  { asked: "/", row: "/ first link during loading", stay: true, steps: [pressEarly("first link during loading", ["#experience-hero a[href]", 'main a[href^="/"]'])] },
  { asked: "/", row: "/ menu during loading", steps: [pressEarly("menu during loading", [MENU.replaceAll(":visible", "")])] },
];
/**
 * The name of a visit in the table: its page, or its own name where a page is visited more than once.
 * @param {{ asked: string, row?: string }} scenario
 */
export const rowOf = ({ asked, row }) => row ?? asked;

/** YL-104: the product list in the new look and in today's; the same touches fit both. */
const openProduct = {
  name: "open a product",
  run: async (page) => {
    // The name in the first row, a link in both looks.
    await page.locator("main a[href$='/projects/lifeos']").first().tap();
    await page.waitForFunction(() => location.pathname.endsWith("/projects/lifeos"));
  },
};
const LIST_SCENARIOS = ["/projects", "/tr/projects", "/hi/projects"].map((asked) => ({
  asked,
  steps: [SCENARIOS[0].steps[0], openMenu, changeLanguage, openProduct],
}));

/** YL-085: a section every product page has; on a phone it is folded and the touch opens it. */
const openSection = {
  name: "open a section",
  run: async (page) => {
    await page.locator("#gizlilik:not([open]) > summary").tap();
    await page.waitForFunction(() => document.querySelector("#gizlilik[open]"));
  },
};
const PRODUCT_STEPS = [SCENARIOS[0].steps[0], openMenu, closeMenu, openSection];
const CONTACT_STEPS = SCENARIOS.find((s) => s.asked === "/contact").steps;
/** Every page in English and in Turkish. Four pages fill a job of the workflow; a new product needs a place here (tests/speed-compare.test.ts). */
const PRODUCT_PARTS = [
  ["/projects/lifeos", "/projects/ostinato"],
  ["/projects/braavolabs", "/projects/gravita"],
  ["/projects/lissom", "/projects/jablab"],
  ["/projects/choreia", "/contact"],
];
const PRODUCT_SETS = Object.fromEntries(PRODUCT_PARTS.map((own, i) => {
  const listed = own.map((page) => `/tr${page}`);
  const routes = [...own, ...listed];
  const scenarios = routes.map((asked) => ({ asked, steps: asked.endsWith("/contact") ? CONTACT_STEPS : PRODUCT_STEPS }));
  return [`products-${i + 1}`, { own, listed, routes, desktop: false, scenarios, recorded: "product" }];
}));

/** What is measured. `own`: the addresses speed-compare.mjs asks for on the modelled line; `listed`: the pages lighthouse.mjs opens itself, for the usual set the list it has. */
export const SETS = {
  ...PRODUCT_SETS,
  site: { own: [], listed: ["/", "/tr", "/lab"], routes: ["/", "/tr", "/lab"], desktop: true, scenarios: SCENARIOS, recorded: "home" },
  projects: { own: ["/projects"], listed: ["/tr/projects", "/hi/projects"], routes: ["/projects", "/tr/projects", "/hi/projects"], desktop: false, scenarios: LIST_SCENARIOS, recorded: "projects" },
};
export const SET = process.env.SPEED_SET || "site";
if (!Object.hasOwn(SETS, SET)) throw new Error(`SPEED_SET: one of ${Object.keys(SETS).join(", ")}`);

/** Entries of the browser -> the slowest interaction in ms. */
export function slowestInteraction(entries) {
  return Math.max(SHORTEST_MS, ...entries.filter((e) => e.interactionId > 0).map((e) => e.duration));
}

/**
 * Where the time of the slowest event went, and the long frames (50 ms or more) it met. All times in ms since the page was opened.
 * @param {any[]} entries
 * @param {any[] | null} [frames]
 */
export function partsOf(entries, frames = []) {
  const slowest = entries.filter((e) => e.interactionId > 0 && Number.isFinite(e.startTime)).sort((a, b) => b.duration - a.duration)[0];
  if (!slowest) return undefined;
  const { startTime, duration } = slowest;
  const end = startTime + duration;
  // One touch is several events (pointerdown, pointerup, click), and those answered by the same frame end together (to 8 ms,
  // the browser rounds). Their work belongs together: a slow click must not look like slow drawing behind a quick pointerup.
  const together = entries.filter((e) => e.page === slowest.page && Math.abs(e.startTime + e.duration - end) <= 8 && e.processingEnd > startTime);
  const processingStart = Math.max(startTime, Math.min(...together.map((e) => e.processingStart)));
  const processingEnd = Math.max(...together.map((e) => e.processingEnd));
  return {
    events: together.map((e) => ({ name: e.name, at: Math.round(e.startTime), from: Math.round(e.processingStart), to: Math.round(e.processingEnd), ms: e.duration })),
    at: Math.round(startTime),
    waiting: Math.round(processingStart - startTime),
    own: Math.round(processingEnd - processingStart),
    drawing: Math.max(0, Math.round(end - processingEnd)),
    // null: they could not be read, which is not the same as none.
    frames: frames && frames.filter((f) => f.page === slowest.page && f.startTime < end && f.startTime + f.duration > startTime).sort((a, b) => a.startTime - b.startTime),
  };
}

/** `counted`: the browser's own count of interactions, for each step. None in a step = its touch never arrived. */
export function readVisit(asked, { actions, planned, counted, shown }) {
  const done = actions.map(({ name, entries, frames, newDocument, press }) => ({ name, ms: slowestInteraction(entries), parts: partsOf(entries, frames), newDocument, press }));
  const complete = done.length === planned && counted.length === planned && counted.every((n) => n > 0);
  return { asked, shown, inp: complete ? Math.max(...done.map((a) => a.ms)) : null, actions: done };
}

/**
 * The browser counts anew in every document, and a step can load one. Keeps the last count of each document;
 * `step()` gives what came since the step before, over all of them.
 */
export function interactionCounter() {
  const documents = new Map();
  let before = 0;
  return {
    read: (document, count) => { documents.set(document, Math.max(count, documents.get(document) ?? 0)); },
    documents: () => documents.size,
    step: () => {
      const all = [...documents.values()].reduce((sum, n) => sum + n, 0);
      const since = all - before;
      before = all;
      return since;
    },
  };
}

/** How many interactions the reports of a step belong to. */
export const interactionsIn = (entries) => new Set(entries.filter((e) => e.interactionId > 0).map((e) => `${e.page} ${e.interactionId}`)).size;

/** Runs in the page. */
function longFrames() {
  const ms = (value) => Math.round(value ?? 0);
  return window.__speedFrames.map((f) => ({
    page: performance.timeOrigin, startTime: ms(f.startTime), duration: ms(f.duration), renderStart: ms(f.renderStart), styleAndLayoutStart: ms(f.styleAndLayoutStart),
    scripts: f.scripts.map((s) => ({
      startTime: ms(s.startTime), duration: ms(s.duration), forcedLayout: ms(s.forcedStyleAndLayoutDuration), startedBy: s.invoker,
      file: s.sourceURL.split("/").pop(), function: s.sourceFunctionName, place: s.sourceCharPosition,
    })),
  }));
}

/**
 * Keeps the open page also where the site itself sends the browser on (`location.assign`), which no listener can stop: the next
 * document is answered with "no content", and the browser stays. Only documents are held, everything else loads as always.
 */
export async function stayHere(cdp) {
  cdp.on("Fetch.requestPaused", ({ requestId }) => { cdp.send("Fetch.fulfillRequest", { requestId, responseCode: 204 }).catch(() => {}); });
  await cdp.send("Fetch.enable", { patterns: [{ resourceType: "Document", requestStage: "Request" }] });
}

async function visit(browser, devices, scenario) {
  const { asked, steps, stay } = scenario;
  const context = await browser.newContext({ ...devices["Pixel 7"], locale: "en-US" });
  const actions = [];
  const counter = interactionCounter();
  const counted = [];
  let shown = asked, reason, tooLate = false;
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: SLOWDOWN });
    let entries = [];
    // Handed out at once, so that a full page change loses none.
    await page.exposeBinding("__speedTap", (_source, list) => { entries.push(...list); });
    await page.exposeBinding("__speedCount", (_source, document, count) => { counter.read(document, count); });
    await page.addInitScript((durationThreshold) => {
      // The last word of a document that is left.
      addEventListener("pagehide", () => { window.__speedCount(performance.timeOrigin, performance.interactionCount ?? 0); });
      const send = (list) => window.__speedTap(list.map((e) => ({
        name: e.name, duration: e.duration, interactionId: e.interactionId ?? 0,
        startTime: e.startTime, processingStart: e.processingStart, processingEnd: e.processingEnd, page: performance.timeOrigin,
      })));
      // Only kept here; longFrames() reads them after the step, so that reading costs the measured page nothing.
      window.__speedFrames = [];
      new PerformanceObserver((list) => { window.__speedFrames.push(...list.getEntries()); }).observe({ type: "long-animation-frame", buffered: true });
      new PerformanceObserver((list) => send(list.getEntries())).observe({ type: "event", durationThreshold, buffered: true });
      window.__speedPainted = new Promise((resolve) => {
        new PerformanceObserver((list) => { if (list.getEntriesByName("first-contentful-paint").length) resolve(true); }).observe({ type: "paint", buffered: true });
      });
    }, SHORTEST_MS);
    // Last of all listeners, and only the browser's own step. A step the site takes itself: stayHere().
    if (stay) await page.addInitScript(() => addEventListener("click", (event) => { if (event.target.closest?.("a[href]")) event.preventDefault(); }));
    const early = steps[0].early === true;
    await page.goto(`http://localhost:${PORT}${asked}`, { waitUntil: early ? "commit" : "load" });
    if (stay) await stayHere(cdp);
    if (early) await page.evaluate(() => window.__speedPainted);
    else await page.waitForTimeout(2_500);
    shown = new URL(page.url()).pathname;
    const readCount = async () => counter.read(...await page.evaluate(() => [performance.timeOrigin, performance.interactionCount ?? 0]));
    await readCount();
    for (const step of steps) {
      entries = [];
      const documents = counter.documents();
      const press = await step.run(page);
      // Two frames for the answer, then time for the browser to report it. After an early tap the page also finishes loading.
      if (step.early) await page.waitForLoadState("load");
      await page.waitForTimeout(step.early ? 2_500 : 1_000);
      // All of this page: the frame a touch waits for can have begun before it. partsOf() picks by time. Without them the number still counts.
      const frames = await page.evaluate(longFrames).catch(() => null);
      if (press) press.clicked = await page.evaluate(() => window.__speedPress?.clicked).catch(() => undefined);
      await readCount();
      // Then the number is the answer up to the moment the old document was left, not the loading of the new one. The last
      // count of the old one is often lost on the way, its reports are not: they were handed out before.
      const newDocument = counter.documents() > documents || undefined;
      const since = counter.step();
      counted.push(newDocument ? Math.max(since, interactionsIn(entries)) : since);
      // The long frames of the old document went with it: not read, which is not the same as none.
      actions.push({ name: step.name, entries, frames: newDocument ? null : frames, newDocument, press: press ?? undefined });
    }
  } catch (error) {
    reason = String(error?.message ?? error).split("\n")[0];
    tooLate = error?.early === false;
  } finally {
    await context.close();
  }
  const row = rowOf(scenario);
  const result = readVisit(row, { actions, planned: steps.length, counted, shown: shown === asked ? row : shown });
  return result.inp === null ? { ...result, tooLate, reason: reason ?? `the browser counted no interaction for: ${steps.filter((_, i) => !(counted[i] > 0)).map((s) => s.name).join(", ")}` } : result;
}

/** What the recording holds: tasks, who asked for style and layout, samples of the running functions. */
const RECORDED = ["toplevel", "devtools.timeline", "disabled-by-default-devtools.timeline", "disabled-by-default-devtools.timeline.stack",
  "disabled-by-default-devtools.timeline.invalidationTracking", "disabled-by-default-v8.cpu_profiler", "v8.execute", "loading", "blink.user_timing", "latencyInfo"];

/** A recording slows the page down: its numbers stand outside raw/ and are never compared. */
async function recordHome(browser, devices, out) {
  await browser.startTracing(undefined, { path: path.join(out, `${SETS[SET].recorded}.trace.json`), categories: RECORDED });
  const result = await visit(browser, devices, SETS[SET].scenarios[0]).finally(() => browser.stopTracing());
  writeFileSync(path.join(out, `${SETS[SET].recorded}.json`), JSON.stringify(result, null, 2) + "\n");
}

async function main() {
  const at = process.argv.indexOf("--out");
  if (at < 0 || !process.argv[at + 1]) throw new Error("--out <dir> is missing");
  const out = path.resolve(process.argv[at + 1]);
  const raw = path.join(out, "raw");
  const recording = process.argv.includes("--recording");
  mkdirSync(recording ? out : raw, { recursive: true });
  const { chromium, devices } = await import("@playwright/test");
  const server = spawn(process.execPath, [path.resolve("node_modules/next/dist/bin/next"), "start", "-p", String(PORT)], { stdio: "ignore" });
  let browser;
  try {
    for (const end = Date.now() + 60_000; ; await new Promise((r) => setTimeout(r, 500))) {
      const up = await fetch(`http://localhost:${PORT}/en`, { redirect: "manual" }).then((r) => r.status < 500, () => false);
      if (up) break;
      if (Date.now() > end) throw new Error("server not ready");
    }
    // The Chrome of the machine, the one lighthouse.mjs uses.
    browser = await chromium.launch({ channel: "chrome" });
    if (recording) return await recordHome(browser, devices, out);
    for (const scenario of SETS[SET].scenarios) {
      let result = await visit(browser, devices, scenario);
      const voids = [];
      // A press that came after the takeover measured nothing: another visit, at most two more. Every void one is told.
      for (let more = 2; result.tooLate && more > 0; more -= 1) {
        console.log(`${rowOf(scenario)}: void (${result.reason}), once more`);
        voids.push(result.reason);
        result = await visit(browser, devices, scenario);
      }
      writeFileSync(path.join(raw, `${rowOf(scenario).replace(/\W+/g, "") || "root"}.json`), JSON.stringify(voids.length ? { ...result, voids } : result, null, 2) + "\n");
      console.log(`${rowOf(scenario)}: ${result.inp === null ? `failed (${result.reason})` : `${result.inp} ms`}; ${result.actions.map((a) => `${a.name} ${a.ms}${a.newDocument ? " (new document)" : ""}${a.parts ? ` (waiting ${a.parts.waiting}, own ${a.parts.own}, drawing ${a.parts.drawing})` : ""}`).join(", ")}`);
    }
  } finally {
    await browser?.close();
    server.kill("SIGTERM");
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
