import type { Page } from "@playwright/test";

/** Every element's own letters twice as large, as a phone browser's "larger text" does it: sizes in px grow too. */
export const doubleEveryLetter = (page: Page) =>
  page.evaluate(() => {
    const all = [...document.querySelectorAll("body, body *")].filter((el): el is HTMLElement => el instanceof HTMLElement);
    const sizes = all.map((el) => parseFloat(getComputedStyle(el).fontSize));
    all.forEach((el, i) => el.style.setProperty("font-size", `${sizes[i] * 2}px`, "important"));
  });

/** Titles whose letters stand outside the window. Text for screen readers only (clipped away) is not looked at. */
export const titlesOutside = (page: Page) =>
  page.evaluate(() => {
    const found: string[] = [];
    for (const title of document.querySelectorAll("main h1, main h2, main h3, main h4")) {
      const texts = document.createTreeWalker(title, NodeFilter.SHOW_TEXT);
      while (texts.nextNode()) {
        const node = texts.currentNode as Text;
        if (getComputedStyle(node.parentElement!).clipPath !== "none") continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        if ([...range.getClientRects()].some((box) => box.width && (box.left < -0.5 || box.right > document.documentElement.clientWidth + 0.5)))
          found.push(node.data.trim().slice(0, 40));
      }
    }
    return found;
  });

/** Any drawn letters in `main` or the footer that stand outside the window. Skips screen-reader text, hidden text and rows that scroll on their own. */
export const textOutside = (page: Page) =>
  page.evaluate(() => {
    const found: string[] = [];
    const width = document.documentElement.clientWidth;
    for (const part of document.querySelectorAll("main, footer")) {
      const texts = document.createTreeWalker(part, NodeFilter.SHOW_TEXT);
      walk: while (texts.nextNode()) {
        const node = texts.currentNode as Text;
        const parent = node.parentElement!;
        if (!node.data.trim() || !parent.checkVisibility({ visibilityProperty: true, opacityProperty: false })) continue;
        for (let el: Element | null = parent; el && el !== document.body; el = el.parentElement) {
          const style = getComputedStyle(el);
          // Clipped, fixed and pointer-less layers are screen-reader text, overlays and decoration.
          if (style.clipPath !== "none" || style.position === "fixed" || style.pointerEvents === "none") continue walk;
          if (style.position === "absolute" && el.getAttribute("aria-hidden") === "true") continue walk;
          if (/auto|scroll/.test(style.overflowX) && el.scrollWidth > el.clientWidth) continue walk;
        }
        const range = document.createRange();
        range.selectNodeContents(node);
        if ([...range.getClientRects()].some((box) => box.width > 1 && box.right > 0 && (box.left < -0.5 || box.right > width + 0.5)))
          found.push(node.data.trim().slice(0, 40));
      }
    }
    return found;
  });

/** Words of 2 to 8 letters drawn over more than `most` lines. Scripts that break between any two letters are not looked at. */
export const brokenWords = (page: Page, most = 1) =>
  page.evaluate((most) => {
    for (const closed of document.querySelectorAll("details")) closed.open = true;
    const found: string[] = [];
    const texts = document.createTreeWalker(document.querySelector("main")!, NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) {
      const node = texts.currentNode as Text;
      if (!node.parentElement!.checkVisibility({ visibilityProperty: true })) continue;
      for (const word of node.data.matchAll(/(?<![^\s])[\p{Script=Latin}\p{Script=Arabic}\p{N}]{2,8}(?![^\s.,:;!?])/gu)) {
        const range = document.createRange();
        range.setStart(node, word.index);
        range.setEnd(node, word.index + word[0].length);
        const lines = new Set([...range.getClientRects()].filter((box) => box.width > 0).map((box) => Math.round(box.top / 4)));
        if (lines.size > most) found.push(word[0]);
      }
    }
    return found;
  }, most);
