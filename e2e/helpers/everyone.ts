import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, type Page } from "@playwright/test";

// YL-043: the 3D build for everyone. Shared by the `experience-everyone-*` specs (project `w8-regression`, the build
// with NEXT_PUBLIC_W8_EXPERIENCE=1). Everything here reads what the browser really has: the place and the pixels of the
// focused control, the accessibility tree, the colours on the screen. See docs/operations/accessibility-3d.md.

export type ThemeChoice = "dark" | "light" | "system";
export const THEMES: readonly ThemeChoice[] = ["dark", "light", "system"];

export const LOCALES = [
  { locale: "tr", prefix: "/tr", dir: "ltr" },
  { locale: "en", prefix: "", dir: "ltr" },
  { locale: "ar", prefix: "/ar", dir: "rtl" },
] as const;
export type Lang = (typeof LOCALES)[number];

/** The site's own words in this language, as the page gets them. */
export const textsOf = (lang: Lang) =>
  JSON.parse(readFileSync(path.resolve(process.cwd(), `messages/${lang.locale}.json`), "utf8")) as {
    header: { skipToContent: string; menuOpen: string; mainNavigation: string };
    experience: { plainPage: string };
  };

/** Home is "/" for English: the prefix alone would be empty. */
export const at = (lang: Lang, path: string) => (path === "/" ? lang.prefix || "/" : `${lang.prefix}${path}`);

/** One page of each kind of the 3D build: product, legal, contact. The home page has its own cases (3D and linear). */
export const PAGES = [
  { name: "product", path: "/projects/lifeos" },
  { name: "legal", path: "/privacy" },
  { name: "contact", path: "/contact" },
] as const;

export const PHONE = { width: 390, height: 844 };
export const DESKTOP = { width: 1280, height: 800 };

/**
 * One moment of each stage that shows text (the crossing between proof and mission has none), where the stage and its
 * card are fully drawn. The runner's software renderer draws it. Proof has two panels, one after the other: its middle is
 * the change between them, so the middle of the first panel is taken. Vision is taken before its room turns dark again.
 */
export const SCENE_MOMENTS = [
  { stage: "hero", progress: 0 },
  { stage: "portfolio", progress: 0.235 },
  { stage: "proof", progress: 0.5225 },
  { stage: "mission", progress: 0.72 },
  { stage: "vision", progress: 0.783 },
  { stage: "values", progress: 0.885 },
  { stage: "stella", progress: 0.935 },
  { stage: "closing", progress: 0.995 },
] as const;

export async function prepare(page: Page, theme: ThemeChoice = "dark") {
  await page.route("**/*", (route) =>
    ["localhost", "127.0.0.1"].includes(new URL(route.request().url()).hostname) ? route.continue() : route.abort());
  await page.addInitScript((value) => localStorage.setItem("yula.appearance.v1", value), theme);
}

type Frames = { held: boolean; next: typeof requestAnimationFrame };

/** Lets `openScene` stop the scene once it is drawn. Before the page's own scripts, so before `goto`. */
async function prepareHold(page: Page) {
  await page.addInitScript(() => {
    const frames: Frames = { held: false, next: window.requestAnimationFrame.bind(window) };
    (window as unknown as { __frames: Frames }).__frames = frames;
    // A frame asked for while the page is held is never drawn.
    window.requestAnimationFrame = (callback) => frames.next((time) => {
      if (!frames.held) callback(time);
    });
  });
}

/** Loaded, the theme decided, the entrance over: what is measured after this no longer moves by itself. */
export async function settle(page: Page) {
  await page.waitForLoadState("load");
  await expect(page.locator("html")).toHaveAttribute("data-theme", /dark|light/);
  const journey = page.locator("[data-yula-experience]");
  if (await journey.count()) {
    await expect(journey).toHaveAttribute("data-experience-ready", "true", { timeout: 75_000 });
    await expect(journey).toHaveAttribute("data-loader-visible", "false", { timeout: 30_000 });
  }
  await expect(page.locator(".theme-control select:disabled")).toHaveCount(0);
  // The mono typeface is asked for only after the first text is drawn (src/lib/mono-later.ts): wait for that, then for the file.
  await expect(page.locator("html[data-mono-later]")).toHaveCount(0);
  await page.evaluate(() => {
    void document.body.offsetHeight; // the layout that asks for the file
    return document.fonts.ready.then(() => undefined);
  });
}

export const ACTIVE_STAGE = '[data-experience-stage][data-active="true"]';

/**
 * The scene at one moment, with a real canvas. Some stages redraw without end, and a software renderer needs so long for
 * one picture that every later step waits for it (three minutes for one walk with Tab). So the last drawn picture is
 * held: the page gets no more frames of its own. Its texts, controls, focus and styles are the real ones.
 * `groundSecond` stops the opening's moving ground at that second of its cycle; without it, it stands wherever it has got to.
 * `alsoWaitFor` is waited for before the last picture is held, with two more pictures after it.
 */
export async function openScene(
  page: Page, lang: Lang, { stage, progress }: (typeof SCENE_MOMENTS)[number], groundSecond?: number, alsoWaitFor?: () => Promise<unknown>,
) {
  await prepareHold(page);
  const ground = groundSecond === undefined ? "" : `&bgFreeze=${groundSecond}`;
  await page.goto(`${at(lang, "/")}?capture=1&progress=${progress}&tier=low${ground}`, { waitUntil: "domcontentloaded" });
  await settle(page);
  if (ground) {
    // The ground fades in over the scene's first 3 s (KV_FADE in GridRoom.tsx), which no attribute tells; then one more picture.
    await page.waitForTimeout(3_500);
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  }
  if (alsoWaitFor) {
    await alsoWaitFor();
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  }
  await expect(page.locator("canvas"), "the 3D scene is drawn, not its fallback").toHaveCount(1);
  await expect(page.locator("[data-yula-experience]")).toHaveAttribute("data-stage", stage);
  await expect(page.locator(ACTIVE_STAGE)).toHaveCount(1);
  await page.evaluate(() => {
    (window as unknown as { __frames: Frames }).__frames.held = true;
  });
}

/**
 * Entrances and colour changes with an end are taken to that end: a text is judged as it stays, not half faded in.
 * `weakTexts` needs this for itself too: it hides all text for its picture, and a link with a colour transition comes
 * back from that over 300 ms, so the next screen of the same page was read with half transparent text.
 */
async function finishEntrances(page: Page) {
  await page.evaluate(async () => {
    const next = (window as unknown as { __frames?: Frames }).__frames?.next ?? requestAnimationFrame;
    // A second round: an element that came into view starts its entrance one frame later.
    for (let round = 0; round < 2; round += 1) {
      await new Promise((resolve) => next(() => next(resolve)));
      for (const animation of document.getAnimations()) {
        if (Number.isFinite(Number(animation.effect?.getComputedTiming().endTime ?? Infinity))) animation.finish();
      }
    }
  });
}

// ---------------------------------------------------------------- keyboard

export type Stop = {
  key: string;
  label: string;
  region: string;
  /** Inside <main>, whatever the region is: the opening page has its own header there. */
  inMain: boolean;
  /**
   * Page coordinates; `fixed` controls keep their place while the page scrolls. What a sideways row has scrolled is
   * added too: the row moves with every Tab, and its cards must be compared as they stand next to each other.
   */
  box: { x: number; y: number; w: number; h: number };
  fixed: boolean;
  /** Empty when the control can be seen, else what hides it. */
  hidden: string;
};

const STEP_LIMIT = 200;

/** Numbers every control a keyboard must reach: shown, enabled, not inert, not taken out with tabindex=-1. */
async function numberControls(page: Page, within: string): Promise<string[]> {
  return page.evaluate((scope) => {
    const keys: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>("a[href], button, input, select, textarea, summary, [tabindex]")) {
      if (el.tabIndex < 0 || el.closest("[inert]") || (el as HTMLButtonElement).disabled) continue;
      if (!el.closest(scope) || !el.checkVisibility({ visibilityProperty: true })) continue;
      const key = `${keys.length + 1}`;
      el.dataset.everyoneKey = key;
      keys.push(key);
    }
    return keys;
  }, within);
}

/** Where the focus is now, once the page has stopped scrolling towards it and its entrance is over. */
export async function currentStop(page: Page): Promise<Stop | null> {
  return page.evaluate(async () => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body || el === document.documentElement) return null;
    // A transparent native select sits inside the label that draws the round button and its ring.
    const shown = getComputedStyle(el).opacity === "0" ? (el.closest("label") ?? el) : el;
    const next = (window as unknown as { __frames?: Frames }).__frames?.next ?? requestAnimationFrame;
    const opacityOf = () => {
      let opacity = 1;
      for (let node: Element | null = shown; node; node = node.parentElement) opacity *= Number(getComputedStyle(node).opacity);
      return opacity;
    };
    let still = 0;
    let last = "";
    for (let frame = 0; frame < 180 && still < 4; frame += 1) {
      await new Promise((resolve) => next(resolve));
      const r = shown.getBoundingClientRect();
      const now = [r.x, r.y, scrollY, opacityOf() * 100].map(Math.round).join();
      still = now === last ? still + 1 : 0;
      last = now;
    }
    const r = shown.getBoundingClientRect();
    let fixed = false;
    const opacity = opacityOf();
    const scrolled = { x: scrollX, y: scrollY };
    for (let node: HTMLElement | null = shown; node && node !== document.body; node = node.parentElement) {
      const { position } = getComputedStyle(node);
      if (position === "fixed" || position === "sticky") fixed = true;
      if (node === shown) continue;
      scrolled.x += node.scrollLeft;
      scrolled.y += node.scrollTop;
    }
    // Each piece for itself: the middle of a link broken over two lines can be empty paper.
    const hit = [...shown.getClientRects()].some((piece) => [[0.5, 0.5], [0.1, 0.5], [0.9, 0.5], [0.5, 0.15], [0.5, 0.85]].some(([px, py]) => {
      const top = document.elementFromPoint(piece.x + piece.width * px!, piece.y + piece.height * py!);
      return Boolean(top && shown.contains(top));
    }));
    const hidden = r.width < 1 || r.height < 1 ? "no size" : opacity < 0.5 ? `opacity ${opacity.toFixed(2)}` : hit ? "" : "covered or off the screen";
    const label = (el.getAttribute("aria-label") ?? (el as HTMLInputElement).labels?.[0]?.textContent ?? el.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 40);
    return {
      key: el.dataset.everyoneKey ?? "",
      label: `${el.tagName.toLowerCase()} "${label}"`,
      region: el.closest("dialog") ? "dialog" : el.closest("header") && !el.closest("section") ? "header" : el.closest("footer") ? "footer" : el.closest("main") ? "main" : "page",
      inMain: Boolean(el.closest("main")),
      box: { x: r.x + scrolled.x, y: r.y + scrolled.y, w: r.width, h: r.height },
      fixed,
      hidden,
    };
  });
}

/**
 * Native radio buttons of one name are one stop for Tab; the arrow keys go on inside the group. Walks once around the
 * group from the focused option, back to where it began, and returns the keys of the options that got the focus and
 * could be seen with it. An arrow key chooses the option it reaches: that is what the browser does for a person too.
 */
async function walkRadios(page: Page): Promise<string[]> {
  const others = await page.evaluate(() => {
    const el = document.activeElement;
    if (!(el instanceof HTMLInputElement) || el.type !== "radio" || !el.name) return 0;
    return [...document.querySelectorAll<HTMLInputElement>('input[type="radio"][data-everyone-key]')]
      .filter((radio) => radio !== el && radio.name === el.name && radio.form === el.form).length;
  });
  const reached: string[] = [];
  for (let step = 0; others > 0 && step <= others; step += 1) {
    await page.keyboard.press("ArrowDown");
    const option = await currentStop(page);
    if (option?.key && !option.hidden) reached.push(option.key);
  }
  return reached;
}

/**
 * Tab from the top until the focus leaves the page: that it does leave is the proof that nothing holds it.
 * `each` runs at every stop, before the next Tab. With `within` only that part is walked, and leaving it is the end.
 */
export async function walk(page: Page, each?: (stop: Stop) => Promise<void>, within = "html") {
  const expected = await numberControls(page, within);
  const stops: Stop[] = [];
  const reached = new Set<string>();
  let left = false;
  for (let step = 0; step < STEP_LIMIT; step += 1) {
    await page.keyboard.press("Tab");
    const stop = await currentStop(page);
    if (!stop || (stops.length > 0 && stop.key === stops[0]!.key)) {
      left = true;
      break;
    }
    if (!stop.key && within !== "html") {
      // Before the part (the skip link) or after it.
      if (!stops.length) continue;
      left = true;
      break;
    }
    stops.push(stop);
    reached.add(stop.key);
    await each?.(stop);
    for (const key of await walkRadios(page)) reached.add(key);
  }
  const missed = await page.evaluate((keys) => keys.map((key) => {
    const el = document.querySelector<HTMLElement>(`[data-everyone-key="${key}"]`);
    return el ? `${el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") ?? (el as HTMLInputElement).labels?.[0]?.textContent ?? el.textContent ?? "").trim().slice(0, 40)}"` : `gone ${key}`;
  }), expected.filter((key) => !reached.has(key)));
  return { stops, left, missed };
}

/**
 * Steps that go against the reading order: back in the line, or up without going on to a next column (also straight up
 * in the same column). `rtl` reads from the right. Header, content and footer are compared each for itself; the walk itself proves their order.
 */
export function stepsAgainstReading(stops: Stop[], rtl: boolean): string[] {
  const start = (stop: Stop) => (rtl ? -(stop.box.x + stop.box.w) : stop.box.x);
  const wrong: string[] = [];
  for (let i = 1; i < stops.length; i += 1) {
    const [a, b] = [stops[i - 1]!, stops[i]!];
    if (a.region !== b.region || a.fixed !== b.fixed) continue;
    const overlap = Math.min(a.box.y + a.box.h, b.box.y + b.box.h) - Math.max(a.box.y, b.box.y);
    const sameLine = overlap > Math.min(a.box.h, b.box.h) / 2;
    const above = !sameLine && b.box.y < a.box.y;
    if (sameLine ? start(b) < start(a) - 1 : above && start(b) <= start(a) + 1) wrong.push(`${a.label} -> ${b.label}`);
  }
  return wrong;
}

export const regionsOf = (stops: Stop[]) => stops.map((stop) => stop.region).filter((region, i, all) => region !== all[i - 1]);

/**
 * How much of the picture changes, with at least 3:1 between before and after (WCAG 1.4.11), when the focused control
 * gets its mark. In CSS pixels against the length of the control's edge, for the whole edge and for the weakest of its
 * four sides: 1 = a line of one pixel. A side outside the window and a link broken over lines are left out of the sides.
 */
export async function focusMark(page: Page): Promise<{ all: number; side: number }> {
  const clip = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement;
    const shown = getComputedStyle(el).opacity === "0" ? (el.closest("label") ?? el) : el;
    const r = shown.getBoundingClientRect();
    const x = Math.max(0, r.x - 10);
    const y = Math.max(0, r.y - 10);
    return {
      x, y, width: Math.min(innerWidth, r.right + 10) - x, height: Math.min(innerHeight, r.bottom + 10) - y,
      box: { left: r.left - x, top: r.top - y, right: r.right - x, bottom: r.bottom - y },
      whole: shown.getClientRects().length === 1,
      inside: { left: r.left >= 4, top: r.top >= 4, right: r.right <= innerWidth - 4, bottom: r.bottom <= innerHeight - 4 },
    };
  });
  const shot = async () => (await page.screenshot({ clip: { x: clip.x, y: clip.y, width: clip.width, height: clip.height }, animations: "disabled", caret: "hide", scale: "css" })).toString("base64");
  const on = await shot();
  await page.evaluate(() => {
    const el = document.activeElement as HTMLElement;
    (window as unknown as { __back: HTMLElement }).__back = el;
    el.blur();
  });
  const off = await shot();
  await page.evaluate(() => (window as unknown as { __back: HTMLElement }).__back.focus({ preventScroll: true }));
  return page.evaluate(async ({ a, b, clip }) => {
    const pixels = async (data: string) => {
      const image = new Image();
      image.src = `data:image/png;base64,${data}`;
      await image.decode();
      const context = new OffscreenCanvas(image.width, image.height).getContext("2d")!;
      context.drawImage(image, 0, 0);
      return context.getImageData(0, 0, image.width, image.height);
    };
    const channel = (c: number) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4);
    const light = (d: Uint8ClampedArray, i: number) => 0.2126 * channel(d[i]!) + 0.7152 * channel(d[i + 1]!) + 0.0722 * channel(d[i + 2]!);
    const [one, two] = [await pixels(a), await pixels(b)];
    const { box } = clip;
    const count = { left: 0, right: 0, top: 0, bottom: 0 };
    let all = 0;
    for (let i = 0; i < one.data.length; i += 4) {
      const [l1, l2] = [light(one.data, i), light(two.data, i)];
      if ((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05) < 3) continue;
      all += 1;
      const [x, y] = [(i / 4) % one.width, Math.floor(i / 4 / one.width)];
      // The band of each side: from 10 px outside to 4 px inside the edge.
      if (x < box.left + 4) count.left += 1;
      if (x >= box.right - 4) count.right += 1;
      if (y < box.top + 4) count.top += 1;
      if (y >= box.bottom - 4) count.bottom += 1;
    }
    const [w, h] = [box.right - box.left, box.bottom - box.top];
    const sides = (["left", "right", "top", "bottom"] as const)
      .filter((side) => clip.whole && clip.inside[side])
      .map((side) => count[side] / (side === "left" || side === "right" ? h : w));
    return { all: all / (2 * (w + h)), side: sides.length ? Math.min(...sides) : 1 };
  }, { a: on, b: off, clip });
}

/** Empty when the mark of the focused control is at least one pixel wide, on every side that can be judged. */
export async function weakMark(page: Page, stop: Stop): Promise<string[]> {
  const { all, side } = await focusMark(page);
  if (all >= 0.9 && side >= 0.6 && (all < 1 || side < 0.7)) {
    console.log(`close to the limit: mark of ${stop.region} ${stop.label}, ${all.toFixed(2)} (0.9), weakest side ${side.toFixed(2)} (0.6), ${new URL(page.url()).pathname}`);
  }
  return all < 0.9 || side < 0.6 ? [`${stop.region} ${stop.label}: ${all.toFixed(2)}, weakest side ${side.toFixed(2)}`] : [];
}
export const unseen = (stops: Stop[]) => stops.filter((stop) => stop.hidden).map((stop) => `${stop.label}: ${stop.hidden}`);

// ---------------------------------------------------------------- screen reader

export type Spoken = {
  role: string;
  name: string;
  level?: number;
  live?: string;
  invalid?: string;
  description: string;
  focusable: boolean;
  /** Roles from the page down to this node. */
  parents: string[];
};

type AXValue = { value?: unknown };
type AXNode = {
  nodeId: string;
  parentId?: string;
  ignored: boolean;
  role?: AXValue;
  name?: AXValue;
  description?: AXValue;
  properties?: { name: string; value: AXValue }[];
  childIds?: string[];
};

/** The accessibility tree as the browser gives it to a screen reader, in reading order. */
export async function readTree(page: Page): Promise<Spoken[]> {
  const cdp = await page.context().newCDPSession(page);
  const { nodes } = (await cdp.send("Accessibility.getFullAXTree")) as unknown as { nodes: AXNode[] };
  await cdp.detach();
  const byId = new Map(nodes.map((node) => [node.nodeId, node]));
  const out: Spoken[] = [];
  const visit = (node: AXNode, parents: string[]) => {
    const property = (key: string) => node.properties?.find((entry) => entry.name === key)?.value.value;
    const role = String(node.role?.value ?? "");
    if (!node.ignored) {
      out.push({
        role,
        name: String(node.name?.value ?? "").trim(),
        description: String(node.description?.value ?? ""),
        level: property("level") as number | undefined,
        live: property("live") as string | undefined,
        invalid: property("invalid") as string | undefined,
        focusable: property("focusable") === true,
        parents,
      });
    }
    const below = node.ignored ? parents : [...parents, role];
    for (const id of node.childIds ?? []) {
      const child = byId.get(id);
      if (child) visit(child, below);
    }
  };
  const root = nodes.find((node) => !node.parentId);
  if (root) visit(root, []);
  return out;
}

/** Every control must have one. */
export const CONTROLS = ["link", "button", "combobox", "textbox", "checkbox", "slider", "DisclosureTriangle"];

export const namesOf = (tree: Spoken[], role: string) => tree.filter((node) => node.role === role).map((node) => node.name);
/** What has one of the roles but no name, with the place where it stands. */
export const nameless = (tree: Spoken[], roles: string[]) =>
  tree.filter((node) => roles.includes(node.role) && !node.name).map((node) => `${node.role} in ${node.parents.slice(-4).join(" > ")}`);

/** The headings on the screen as they are spoken: without a hidden arrow, and whatever case the design gives them. */
export const headingsShown = (page: Page, lang: Lang, selector = "h1, h2, h3, h4") => page.evaluate(([css, locale]) =>
  [...document.querySelectorAll<HTMLElement>(css!)]
    .filter((el) => el.checkVisibility({ visibilityProperty: true }))
    .map((el) => {
      const copy = el.cloneNode(true) as HTMLElement;
      copy.querySelectorAll("[aria-hidden='true']").forEach((hidden) => hidden.remove());
      return { text: copy.textContent!.replace(/\s+/g, "").toLocaleUpperCase(locale), hidden: Boolean(el.closest("[aria-hidden='true'], [inert]")) };
    }), [selector, lang.locale]);
export const headingsRead = (tree: Spoken[], lang: Lang) =>
  namesOf(tree, "heading").map((text) => text.replace(/\s+/g, "").toLocaleUpperCase(lang.locale));

// ---------------------------------------------------------------- contrast

/** `place`: the line in the window (x, y, width, height) and how far the page was scrolled; `ground`: the pixel that decides. */
export type Weak = { text: string; ratio: number; needs: number; size: string; place: string; ground: string };
export const showWeak = (weak: Weak[]) =>
  weak.map(({ text, ratio, needs, size, place, ground }) => `"${text}" ${ratio} < ${needs} (${size}) at ${place} on ${ground}`);
/** A value that passes by less than this is printed: the next change of the page can turn it over. */
const CLOSE = 0.1;

/**
 * Every shown text against the pixels that are really behind it: one picture of the window with all text made
 * transparent, then the text colour (with its opacity) laid over each pixel under each line. The value is the one that
 * 95 % of the pixels under the text reach, so a single line of the grid behind a letter does not decide.
 * Two kinds of text are not on the screen and not measured: text for screen readers in a box of one pixel, and the part
 * of a line that lies under a layer (the sticky header with the line at its lower edge).
 * Large text (24 px, or 18.66 px bold) needs 3, other text 4.5 (WCAG 1.4.3).
 * What passes by less than 0.1 is written into the log of the run.
 */
export async function weakTexts(page: Page, within?: string): Promise<{ measured: number; inside: number; weak: Weak[] }> {
  await finishEntrances(page);
  const texts = await page.evaluate((selector) => {
    const context = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true })!;
    const rgba = (value: string) => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = value;
      context.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
      return [r!, g!, b!, a! / 255];
    };
    // The overlay of the scene lets the pointer through; while the texts are collected every layer answers.
    const layers = new CSSStyleSheet();
    layers.replaceSync("*{pointer-events:auto!important}");
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, layers];
    const spokenOnly = (el: Element) => {
      for (let up: Element | null = el; up; up = up.parentElement) {
        const r = up.getBoundingClientRect();
        if (r.width <= 1 && r.height <= 1 && getComputedStyle(up).overflowX !== "visible") return true;
      }
      return false;
    };
    const covered = (el: Element, x: number, y: number) => {
      for (const over of document.elementsFromPoint(x, y)) {
        if (el.contains(over) || over.contains(el)) return false;
        if (rgba(getComputedStyle(over).backgroundColor)[3]! > 0.5) return true;
      }
      return false;
    };
    const found: { text: string; color: number[]; needs: number; size: string; rects: number[][]; inside: boolean }[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const shown: { text: string; el: Element; rects: DOMRect[] }[] = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const range = document.createRange();
      range.selectNodeContents(node);
      if (node.parentElement) shown.push({ text: node.textContent?.trim() ?? "", el: node.parentElement, rects: [...range.getClientRects()] });
    }
    // What stands in a field is no text node: its value, or the chosen option.
    for (const field of document.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>("input:not([type=checkbox], [type=radio]), select, textarea")) {
      const text = field instanceof HTMLSelectElement ? field.selectedOptions[0]?.textContent?.trim() ?? "" : field.value.trim();
      const r = field.getBoundingClientRect();
      shown.push({ text, el: field, rects: [new DOMRect(r.x + 8, r.y + 8, r.width - 16, r.height - 16)] });
    }
    for (const { text, el, rects: boxes } of shown) {
      if (!text || el.closest("script, style, noscript, option, [inert], [disabled]")) continue;
      // Hidden from a screen reader and not on a control: decoration.
      if (el.closest("[aria-hidden='true']") && !el.closest("a, button, label, summary")) continue;
      if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || spokenOnly(el)) continue;
      const style = getComputedStyle(el);
      let opacity = 1;
      for (let up: Element | null = el; up; up = up.parentElement) opacity *= Number(getComputedStyle(up).opacity);
      const rects = boxes
        .filter((r) => r.width > 2 && r.height > 2 && r.x >= 0 && r.y >= 0 && r.right <= innerWidth && r.bottom <= innerHeight)
        // Only where this text is on top: a line under the sticky header is not read there.
        .filter((r) => !covered(el, r.x + r.width / 2, r.y + r.height / 2))
        // Of a line half under it, the part that shows: rows of pixels are taken off as far as the layer reaches, and
        // one more, because a layer can end between two rows.
        .map((r) => {
          const x = r.x + r.width / 2;
          let [top, bottom] = [Math.floor(r.y), Math.floor(r.y) + Math.floor(r.height)];
          const [first, last] = [top, bottom];
          while (top < bottom && covered(el, x, top + 0.5)) top += 1;
          while (bottom > top && covered(el, x, bottom - 0.5)) bottom -= 1;
          if (top > first) top += 1;
          if (bottom < last) bottom -= 1;
          return [r.x, top, r.width, bottom - top];
        })
        .filter(([, , , height]) => height! > 2);
      if (!rects.length) continue;
      const px = parseFloat(style.fontSize);
      const color = rgba(style.color);
      color[3]! *= opacity;
      const large = px >= 24 || (px >= 18.66 && Number(style.fontWeight) >= 700);
      found.push({ text: text.slice(0, 50), color, needs: large ? 3 : 4.5, size: `${px}px`, rects, inside: Boolean(selector && el.closest(selector)) });
    }
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((sheet) => sheet !== layers);
    return found;
  }, within);
  // As a constructed sheet: the content security rule stops an injected <style> element (YL-102).
  await page.evaluate(() => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync("*,*::before,*::after{color:transparent!important;-webkit-text-fill-color:transparent!important;text-shadow:none!important;text-decoration-color:transparent!important;transition:none!important}");
    (window as unknown as { __clear: CSSStyleSheet }).__clear = sheet;
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  });
  const data = (await page.screenshot({ scale: "css" })).toString("base64");
  await page.evaluate(() => {
    const { __clear } = window as unknown as { __clear: CSSStyleSheet };
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((sheet) => sheet !== __clear);
  });
  const near = await page.evaluate(async ({ picture, lines, close }) => {
    const image = new Image();
    image.src = `data:image/png;base64,${picture}`;
    await image.decode();
    const context = new OffscreenCanvas(image.width, image.height).getContext("2d", { willReadFrequently: true })!;
    context.drawImage(image, 0, 0);
    const channel = (c: number) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4);
    const light = (r: number, g: number, b: number) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    const out: { text: string; ratio: number; needs: number; size: string; place: string; ground: string }[] = [];
    for (const { text, color, needs, size, rects } of lines) {
      const ratios: { ratio: number; ground: string }[] = [];
      const mix = (c: number, j: number) => color[j]! * color[3]! + c * (1 - color[3]!);
      for (const [x, y, w, h] of rects) {
        const d = context.getImageData(Math.floor(x!), Math.floor(y!), Math.max(1, Math.floor(w!)), Math.max(1, Math.floor(h!))).data;
        for (let i = 0; i < d.length; i += 4) {
          const back = light(d[i]!, d[i + 1]!, d[i + 2]!);
          const front = light(mix(d[i]!, 0), mix(d[i + 1]!, 1), mix(d[i + 2]!, 2));
          ratios.push({ ratio: (Math.max(back, front) + 0.05) / (Math.min(back, front) + 0.05), ground: `${d[i]} ${d[i + 1]} ${d[i + 2]}` });
        }
      }
      ratios.sort((a, b) => a.ratio - b.ratio);
      const { ratio, ground } = ratios[Math.floor(ratios.length * 0.05)]!;
      if (ratio >= needs + close) continue;
      const place = `${rects.map((rect) => rect.map(Math.round).join(",")).join(" and ")}, scrolled ${Math.round(scrollY)}`;
      out.push({ text, ratio, needs, size, place, ground });
    }
    return out;
  }, { picture: data, lines: texts, close: CLOSE });
  const weak = near.filter(({ ratio, needs }) => ratio < needs).map((line) => ({ ...line, ratio: Math.round(line.ratio * 100) / 100 }));
  for (const { text, ratio, needs, size, place, ground } of near.filter((line) => line.ratio >= line.needs)) {
    console.log(`close to the limit: "${text}" ${ratio.toFixed(3)}, needs ${needs} (${size}) at ${place} on ${ground}, ${new URL(page.url()).pathname}`);
  }
  return { measured: texts.length, inside: texts.filter((text) => text.inside).length, weak };
}
